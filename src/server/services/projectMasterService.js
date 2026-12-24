/**
 * 项目主数据维护服务
 * - 仅允许部门负责人（dept_manager）与管理员修改白名单字段
 * - 被修改过的字段记录为覆盖值；后续归档存储/提取合并时以覆盖值为准，只写入未覆盖字段
 * - 每次修改保存一条完整主数据快照（版本号递增）
 */
const dao = require('../database/dao');
const userMgmtDao = require('../database/userMgmtDao');
const projectMasterDao = require('../database/projectMasterDao');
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
  if (a === null || a === undefined || a === '') {
    return b === null || b === undefined || b === '';
  }
  if (typeof a === 'number' || typeof b === 'number') {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
  }
  return String(a).trim() === String(b).trim();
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
  const merged = dao.getMergedData(projectId);
  const formData = parseFormData(merged);

  const newOverrides = { ...oldOverrides };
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

  if (!changedFields.length) {
    throw httpError(400, '未修改任何主数据字段');
  }

  const run = db.transaction(() => {
    projectMasterDao.saveOverrides(projectId, newOverrides, user, db);

    // 已存在 merged_data 时，同步把覆盖值写入 form_data（非覆盖字段保持归档值）
    if (merged) {
      const nextFormData = { ...formData };
      for (const key of Object.keys(newOverrides)) nextFormData[key] = newOverrides[key];
      const segmentFormData = Array.isArray(merged.segment_form_data) ? merged.segment_form_data : null;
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
    changedFields,
    user
  }, db);
  const snapshots = projectMasterDao.listSnapshots(projectId, { withMaster: true, db });

  return {
    master: masterSnapshot,
    overrides: newOverrides,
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
