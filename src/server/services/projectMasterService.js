/**
 * 项目主数据维护服务
 * - 仅允许部门负责人（dept_manager）与管理员修改白名单字段
 * - 被修改过的字段记录为覆盖值；后续归档存储/提取合并时以覆盖值为准，只写入未覆盖字段
 * - 每次修改保存一条完整主数据快照（版本号递增）
 */
const dao = require('../database/dao');
const userMgmtDao = require('../database/userMgmtDao');
const projectMasterDao = require('../database/projectMasterDao');
const projectMasterSegments = require('./projectMasterSegments');
const { formValue, buildMasterFields } = require('./projectMasterFields');

const EDITABLE_FIELDS = projectMasterDao.EDITABLE_FIELDS;
const EDITABLE_KEYS = projectMasterDao.EDITABLE_KEYS;
const NUMBER_KEYS = EDITABLE_FIELDS.filter((f) => f.type === 'number').map((f) => f.key);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** 是否具备主数据修改角色（管理员 / 部门负责人） */
function canEditMasterByRole(roleCode) {
  return roleCode === 'admin' || roleCode === 'dept_manager';
}

function getRoleCodeOfUser(userId) {
  if (!userId) return '';
  const user = userMgmtDao.getUserWithRelations(userId);
  return user ? (user.roleCode || user.role || '') : '';
}

/** 规范化提交值：文本去首尾空格；数字空值→null，非法数字抛错 */
function normalizeValue(field, raw) {
  if (field.type === 'number') {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/,/g, ''));
    if (!Number.isFinite(n)) throw httpError(400, `「${field.label}」必须是数字`);
    if (n < 0) throw httpError(400, `「${field.label}」不能为负数`);
    return n;
  }
  return raw === null || raw === undefined ? '' : String(raw).trim();
}

function sameValue(a, b) {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return emptyA && emptyB;
  if (typeof a === 'number' || typeof b === 'number') {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
  }
  return String(a).trim() === String(b).trim();
}

/** 规范化分标段提交值：文本去首尾空格；金额入参为元，转万元存储；空值→null */
function normalizeSegmentValue(field, raw) {
  if (field.type === 'number') {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/,/g, ''));
    if (!Number.isFinite(n)) throw httpError(400, `「${field.label}」必须是数字`);
    if (n < 0) throw httpError(400, `「${field.label}」不能为负数`);
    return projectMasterSegments.yuanToWan(n);
  }
  return raw === null || raw === undefined ? '' : String(raw).trim();
}

/** 当前生效值（用于判断字段是否真的被修改） */
function currentEffectiveValue(field, overrides, formData) {
  if (Object.prototype.hasOwnProperty.call(overrides, field.key)) return overrides[field.key];
  if (field.key === 'clientUnit') return formValue(formData, 'clientUnit') || formValue(formData, 'tenderUnit') || '';
  return formValue(formData, field.key);
}

function parseFormData(merged) {
  if (!merged || !merged.form_data) return {};
  if (typeof merged.form_data === 'string') {
    try {
      const obj = JSON.parse(merged.form_data || '{}');
      return obj && typeof obj === 'object' ? obj : {};
    } catch { return {}; }
  }
  return merged.form_data;
}

/**
 * 更新项目主数据
 * @param {string} projectId
 * @param {object} payload 提交字段（白名单字段）
 * @param {{id:string,name:string}} user
 * @returns {{ master: object, snapshots: array, overriddenFields: string[], changedFields: string[], version: number }}
 */
function updateMaster(projectId, payload, user) {
  const db = dao.getDb();
  projectMasterDao.ensureTables(db);

  const project = dao.getProjectWithDepartment(projectId);
  if (!project) throw httpError(404, '项目不存在');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw httpError(400, '参数格式错误');
  }

  const oldOverrides = projectMasterDao.getOverrides(projectId, db);
  const oldSegmentOverrides = projectMasterDao.getSegmentOverrides(projectId, db);
  const merged = dao.getMergedData(projectId);
  const formData = parseFormData(merged);
  const segInfo = projectMasterSegments.collectBaseSegments(project, { mergedData: merged });

  const newOverrides = { ...oldOverrides };
  const newSegmentOverrides = JSON.parse(JSON.stringify(oldSegmentOverrides || {}));
  const changedFields = [];
  for (const field of EDITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(payload, field.key)) continue;
    const submitted = normalizeValue(field, payload[field.key]);
    const before = currentEffectiveValue(field, oldOverrides, formData);
    if (!sameValue(submitted, before)) {
      newOverrides[field.key] = submitted;
      changedFields.push(field.key);
    }
  }

  // 分标段字段（中标单位 / 标书款 / 咨询费/代理费），金额入参为元
  if (payload.segments !== undefined) {
    if (!Array.isArray(payload.segments)) throw httpError(400, '标段信息格式错误');
    const baseByNo = new Map(segInfo.segments.map((s) => [s.segmentNo, s.base]));
    const segNameByNo = new Map(segInfo.segments.map((s) => [s.segmentNo, s.segmentName]));
    for (const row of payload.segments) {
      if (!row || typeof row !== 'object') continue;
      const segNo = Number(row.segmentNo);
      if (!Number.isInteger(segNo) || !baseByNo.has(segNo)) {
        throw httpError(400, `无效的标段序号：${row.segmentNo}`);
      }
      const base = baseByNo.get(segNo) || {};
      const key = String(segNo);
      const segOv = { ...(newSegmentOverrides[key] || {}) };
      for (const field of projectMasterDao.SEGMENT_EDITABLE_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(row, field.key)) continue;
        let submitted;
        try {
          submitted = normalizeSegmentValue(field, row[field.key]);
        } catch (e) {
          const segLabel = segNameByNo.get(segNo) || `标段${segNo}`;
          throw httpError(e.status || 400, `${segLabel}：${e.message}`);
        }
        const hasOv = Object.prototype.hasOwnProperty.call(segOv, field.key);
        let rawBefore = hasOv ? segOv[field.key] : base[field.key];
        // 单标段：原项目级全局费用作为兼容兜底（与展示口径一致）
        if (!hasOv && !segInfo.multi
          && (field.key === 'bidDocumentFee' || field.key === 'contractAmount')
          && Object.prototype.hasOwnProperty.call(oldOverrides, field.key)) {
          rawBefore = oldOverrides[field.key];
        }
        let before;
        if (field.type === 'number') {
          before = rawBefore === null || rawBefore === undefined || rawBefore === '' ? null : Number(rawBefore);
          if (!Number.isFinite(before)) before = null;
        } else {
          before = rawBefore === null || rawBefore === undefined ? '' : String(rawBefore).trim();
        }
        if (!sameValue(submitted, before)) {
          segOv[field.key] = submitted;
          changedFields.push(`segments.${segNo}.${field.key}`);
          // 单标段：标书款/咨询费同步镜像到全局覆盖值，保证既有回款/应收逻辑兼容
          if (!segInfo.multi && (field.key === 'bidDocumentFee' || field.key === 'contractAmount')) {
            newOverrides[field.key] = submitted;
          }
        }
      }
      if (Object.keys(segOv).length) newSegmentOverrides[key] = segOv;
    }
  }

  if (!changedFields.length) {
    throw httpError(400, '未修改任何主数据字段');
  }

  const run = db.transaction(() => {
    projectMasterDao.saveOverrides(projectId, newOverrides, newSegmentOverrides, user, db);

    // 已存在 merged_data 时，同步把覆盖值写入 form_data / segment_form_data（非覆盖字段保持归档值）
    if (merged) {
      const nextFormData = { ...formData };
      for (const key of Object.keys(newOverrides)) nextFormData[key] = newOverrides[key];
      if (!segInfo.multi) {
        const seg1Ov = newSegmentOverrides['1'];
        if (seg1Ov && typeof seg1Ov === 'object') {
          for (const key of Object.keys(seg1Ov)) nextFormData[key] = seg1Ov[key];
        }
      }
      const segmentFormData = Array.isArray(merged.segment_form_data)
        ? projectMasterSegments.applySegmentOverridesToSegmentFormData(newSegmentOverrides, merged.segment_form_data)
        : merged.segment_form_data;
      dao.saveMergedData({
        projectId,
        formData: nextFormData,
        conflicts: merged.conflicts || {},
        segmentFormData
      });
    } else {
      // 无 merged_data 时也刷新查询索引，使部门负责人录入的字段可被搜索/筛选
      try {
        require('../database/projectSearchIndex').rebuildProjectSearchIndex(projectId);
      } catch (e) {
        console.warn('[主数据] 重建查询索引失败:', e.message);
      }
    }
  });
  run();

  try { dao.touchProjectUpdater(projectId, user.id, user.name); } catch { /* ignore */ }

  // 用看板详情相同的构建逻辑生成快照（与页面展示字段一致）
  const boardService = require('./boardService');
  const detail = boardService.getBoardDetail(projectId, { isPrivileged: true, userId: user.id, canEditMaster: true });
  const masterSnapshot = detail && detail.master ? detail.master : buildMasterFields({}, formData, newOverrides);
  // overriddenFields 仅用于页面标记，快照内保留完整数据
  const snapshot = projectMasterDao.createSnapshot(projectId, {
    master: masterSnapshot,
    overrides: newOverrides,
    segmentOverrides: newSegmentOverrides,
    changedFields,
    user
  }, db);
  const snapshots = projectMasterDao.listSnapshots(projectId, { withMaster: true, db });

  return {
    master: masterSnapshot,
    overrides: newOverrides,
    segmentOverrides: newSegmentOverrides,
    overriddenFields: Object.keys(newOverrides),
    changedFields,
    version: snapshot.version,
    snapshot,
    snapshots
  };
}

module.exports = {
  EDITABLE_FIELDS,
  EDITABLE_KEYS,
  NUMBER_KEYS,
  canEditMasterByRole,
  getRoleCodeOfUser,
  updateMaster
};
