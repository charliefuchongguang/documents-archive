/**
 * 存储路径构建与归档就绪校验（仅本地磁盘）
 * - 未归档本地暂存：{localTemp}/{projectId}/{sanitizedFileName}_{fileId 短后缀}
 * - 归档：{localBase}/{region}/【{year}-{采购}-{类型}-{标段编号}】{项目名}/{fileName}
 */
const path = require('path');
const fs = require('fs');
const config = require('../config');
const archiveTemplates = require('../config/archiveTemplates');

/** 本地文件系统单文件名最大字符数（Windows 全路径 260 上限下留足目录余量） */
const LOCAL_MAX_FILE_NAME_CHARS = 120;

/** 文件仍在上传/转换队列中 */
const PROCESSING_STATUSES = new Set(['pending', 'converting']);

/** 文件处理失败（需重试） */
const FAILED_STATUSES = new Set(['convert_failed']);

/** 采购类型代码 → 中文标签 */
const PROCUREMENT_LABELS = {
  G: '工程',
  H: '货物',
  F: '服务'
};

/**
 * 清理路径段中的非法字符（保留中文）
 * @param {string} segment
 * @returns {string}
 */
function sanitizePathSegment(segment) {
  if (!segment) return '未知';
  const cleaned = String(segment)
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || '未知';
}

/**
 * 清理文件名中的非法字符
 * @param {string} fileName
 * @returns {string}
 */
function sanitizeFileName(fileName) {
  if (!fileName) return 'file';
  const cleaned = String(fileName)
    .replace(/[/\\:*?"<>|]/g, '_')
    .trim();
  return cleaned || 'file';
}

/**
 * 拆分文件名与扩展名
 * @param {string} fileName
 * @returns {{ base: string, ext: string }}
 */
function splitFileNameParts(fileName) {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot <= 0) {
    return { base: fileName, ext: '' };
  }
  return { base: fileName.slice(0, lastDot), ext: fileName.slice(lastDot) };
}

/**
 * @param {string} code - G / H / F
 * @returns {string}
 */
function procurementTypeToLabel(code) {
  return PROCUREMENT_LABELS[code] || PROCUREMENT_LABELS.G;
}

/**
 * 本地暂存文件名：只做文件系统字符清洗 + 极端长度裁剪，并追加文件 ID 短后缀保证唯一
 * - 后缀保证「长文件名截断后同名」不会互相覆盖
 * @param {string} fileName
 * @param {string} [fileId]
 * @returns {string}
 */
function buildStagingFileName(fileName, fileId) {
  const safeName = sanitizeFileName(fileName);
  const { base, ext } = splitFileNameParts(safeName);
  const cleanBase = base.replace(/[. ]+$/g, '') || 'file';
  const suffix = fileId
    ? `_${String(fileId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`
    : '';
  const maxBaseLen = Math.max(16, LOCAL_MAX_FILE_NAME_CHARS - ext.length - suffix.length);
  const trimmedBase = cleanBase.length > maxBaseLen ? cleanBase.slice(0, maxBaseLen) : cleanBase;
  return `${trimmedBase.replace(/[. ]+$/g, '') || 'file'}${suffix}${ext}`;
}

/**
 * 暂存相对路径（相对 localStorage.tempPath）
 * @param {string} projectId
 * @param {string} fileName
 * @param {string} [fileId] - 文件 ID，用于生成唯一后缀
 * @returns {string}
 */
function relativeStaging(projectId, fileName, fileId) {
  return `${projectId}/${buildStagingFileName(fileName, fileId)}`;
}

/**
 * 为归档目标路径生成不冲突的相对路径
 * 冲突（本批已占用或磁盘已存在）时在扩展名前追加 _2、_3…（与 ZIP 内重名处理一致）
 * @param {string} relPath - 已清洗的归档相对路径
 * @param {Set<string>} used - 已占用路径（小写比较）
 * @param {(relPath: string) => boolean} [isTaken] - 额外占用判断（如磁盘已存在）
 * @returns {string}
 */
function dedupeArchiveRelPath(relPath, used, isTaken) {
  const key = (p) => p.toLowerCase();
  const occupied = (p) => used.has(key(p)) || (typeof isTaken === 'function' && isTaken(p));

  if (!occupied(relPath)) {
    used.add(key(relPath));
    return relPath;
  }

  const slash = relPath.lastIndexOf('/');
  const dir = slash >= 0 ? relPath.slice(0, slash + 1) : '';
  const name = slash >= 0 ? relPath.slice(slash + 1) : relPath;
  const { base, ext } = splitFileNameParts(name);

  let index = 2;
  let candidate = `${dir}${base}_${index}${ext}`;
  while (occupied(candidate)) {
    index += 1;
    candidate = `${dir}${base}_${index}${ext}`;
  }
  used.add(key(candidate));
  return candidate;
}

/**
 * 归档相对路径（相对 localStorage.basePath）
 * @param {Object} params
 * @returns {string}
 */
function relativeProjectDir({
  region,
  year,
  procurementType,
  categoryName,
  segmentNo,
  projectName
}) {
  const procurementLabel = procurementTypeToLabel(procurementType);
  const dirName = buildProjectDirName({
    year,
    procurementLabel,
    categoryName: sanitizePathSegment(categoryName || '招标'),
    segmentNo,
    projectName
  });
  return `${sanitizePathSegment(region)}/${dirName}`;
}

function relativeArchive({
  region,
  year,
  procurementType,
  categoryName,
  segmentNo,
  projectName,
  folderName,
  fileName
}) {
  const projectDir = relativeProjectDir({
    region,
    year,
    procurementType,
    categoryName,
    segmentNo,
    projectName
  });
  const folderPart = folderName ? `${sanitizePathSegment(folderName)}/` : '';
  const safeFileName = sanitizeFileName(fileName);
  return `${projectDir}/${folderPart}${safeFileName}`;
}

function toFsAbs(root, relPath) {
  const parts = String(relPath || '').split('/').filter(Boolean);
  return path.join(root, ...parts);
}

function localStagingAbs(relPath) {
  return toFsAbs(config.localStorage.tempPath, relPath);
}

function localArchiveAbs(relPath) {
  return toFsAbs(config.localStorage.basePath, relPath);
}

/**
 * 解析本地绝对路径：归档目录优先，其次暂存目录
 * @param {string|null} relPath
 * @returns {string|null}
 */
function resolveLocalAbs(relPath) {
  if (!relPath) return null;
  const archiveAbs = localArchiveAbs(relPath);
  if (fs.existsSync(archiveAbs) && fs.statSync(archiveAbs).isFile()) {
    return archiveAbs;
  }
  const stagingAbs = localStagingAbs(relPath);
  if (fs.existsSync(stagingAbs) && fs.statSync(stagingAbs).isFile()) {
    return stagingAbs;
  }
  return null;
}

function hasLocalFile(relPath) {
  return !!resolveLocalAbs(relPath);
}

/**
 * 是否可读取存储文件（仅本地磁盘）
 * @param {{ local_path?: string }} file
 * @returns {boolean}
 */
function hasStoredFile(file) {
  if (!file) return false;
  return hasLocalFile(file.local_path);
}

/**
 * 构建项目目录名（不含 basePath / region）
 * @param {Object} params
 * @returns {string}
 */
function buildProjectDirName({ year, procurementLabel, categoryName, segmentNo, projectName }) {
  const segLabel = segmentNo !== undefined && segmentNo !== null ? String(segmentNo) : '0';
  const tag = `【${year}-${procurementLabel}-${categoryName}-${segLabel}】`;
  return `${tag}${sanitizePathSegment(projectName)}`;
}

/**
 * 解析中标通知书日期
 * @param {string} str
 * @returns {Date|null}
 */
function parseWinNoticeDate(str) {
  if (!str) return null;
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * 是否应忽略的咨询合同：对内/内部/分包合同（不参与摘录字段合并）
 * @param {Object} file
 * @returns {boolean}
 */
function isInternalConsultContract(file) {
  if (!file || file.doc_type !== 'consult_contract') return false;
  const name = String(file.file_name || '');
  if (/对内|内部|分包|协作合同/.test(name)) return true;
  if (!file.extracted_data) return false;
  try {
    const data = typeof file.extracted_data === 'string'
      ? JSON.parse(file.extracted_data)
      : file.extracted_data;
    return !!(data && data.isInternal === true);
  } catch {
    return false;
  }
}

/**
 * 从文件列表构建全局与标段提取映射
 * @param {Array} files
 * @returns {{ globalExtracted: Object, segmentExtractedMap: Object }}
 */
function buildExtractedMaps(files) {
  const globalExtracted = {};
  const segmentExtractedMap = {};

  files.forEach((file) => {
    if (isInternalConsultContract(file)) return;
    if (!file.extracted_data) return;
    try {
      const data = typeof file.extracted_data === 'string'
        ? JSON.parse(file.extracted_data)
        : file.extracted_data;
      if (data && typeof data === 'object') delete data.isInternal;
      const segNo = file.segment_no || 0;
      if (segNo === 0) {
        Object.assign(globalExtracted, data);
      } else {
        if (!segmentExtractedMap[segNo]) segmentExtractedMap[segNo] = {};
        Object.assign(segmentExtractedMap[segNo], data);
      }
    } catch {
      /* 忽略解析失败 */
    }
  });

  return { globalExtracted, segmentExtractedMap };
}

/**
 * 收集所有可用的中标通知书日期
 * @param {Array} files
 * @param {Object} mergedFormData
 * @param {Object} segmentExtractedMap
 * @param {Array} [extraSegmentFormData] - 审核请求体中的标段表单（可选）
 * @returns {Date[]}
 */
function collectWinNoticeDates(files, mergedFormData, segmentExtractedMap, extraSegmentFormData) {
  const dates = [];

  files
    .filter((f) => f.doc_type === 'win_notice')
    .forEach((file) => {
      if (!file.extracted_data) return;
      try {
        const data = typeof file.extracted_data === 'string'
          ? JSON.parse(file.extracted_data)
          : file.extracted_data;
        const d = parseWinNoticeDate(data.winNoticeDate);
        if (d) dates.push(d);
      } catch {
        /* 忽略 */
      }
    });

  const globalDate = parseWinNoticeDate(mergedFormData?.winNoticeDate);
  if (globalDate) dates.push(globalDate);

  Object.values(segmentExtractedMap || {}).forEach((seg) => {
    const d = parseWinNoticeDate(seg?.winNoticeDate);
    if (d) dates.push(d);
  });

  if (Array.isArray(extraSegmentFormData)) {
    extraSegmentFormData.forEach((item) => {
      const formData = item?.formData || item;
      const d = parseWinNoticeDate(formData?.winNoticeDate);
      if (d) dates.push(d);
    });
  }

  return dates;
}

/**
 * 取最早中标通知书年份（4 位）
 * @returns {string|null}
 */
function getEarliestWinNoticeYear(files, mergedFormData, segmentExtractedMap, extraSegmentFormData) {
  const dates = collectWinNoticeDates(
    files,
    mergedFormData,
    segmentExtractedMap,
    extraSegmentFormData
  );
  if (dates.length === 0) return null;
  const earliest = dates.reduce((min, d) => (d < min ? d : min), dates[0]);
  return String(earliest.getFullYear());
}

/**
 * 判断中标通知书日期字符串是否有效
 * @param {*} val
 * @returns {boolean}
 */
function isValidWinNoticeDateValue(val) {
  const d = parseWinNoticeDate(val);
  return !!d;
}

/**
 * 收集指定标段（1-based）的中标通知书日期
 * @param {number} segNo
 * @param {Array} files
 * @param {Object} segmentExtractedMap
 * @param {Array} extraSegmentFormData
 * @returns {Date|null}
 */
function getSegmentWinNoticeDate(segNo, files, segmentExtractedMap, extraSegmentFormData) {
  const dates = [];

  (files || [])
    .filter((f) => f.doc_type === 'win_notice' && (f.segment_no || 0) === segNo)
    .forEach((file) => {
      if (!file.extracted_data) return;
      try {
        const data = typeof file.extracted_data === 'string'
          ? JSON.parse(file.extracted_data)
          : file.extracted_data;
        const d = parseWinNoticeDate(data.winNoticeDate);
        if (d) dates.push(d);
      } catch {
        /* 忽略 */
      }
    });

  const fromMap = parseWinNoticeDate(segmentExtractedMap?.[segNo]?.winNoticeDate);
  if (fromMap) dates.push(fromMap);

  const formItem = Array.isArray(extraSegmentFormData) ? extraSegmentFormData[segNo - 1] : null;
  const formData = formItem?.formData || formItem;
  const fromForm = parseWinNoticeDate(formData?.winNoticeDate);
  if (fromForm) dates.push(fromForm);

  if (dates.length === 0) return null;
  return dates.reduce((min, d) => (d < min ? d : min), dates[0]);
}

/**
 * 校验中标通知书日期是否满足单/多标段要求
 * @param {Object} project
 * @param {Array} files
 * @param {Object} mergedFormData
 * @param {Object} segmentExtractedMap
 * @param {Array} [extraSegmentFormData]
 * @returns {{ ok: boolean, error?: string, year: string|null }}
 */
function validateWinNoticeDateRequirements(
  project,
  files,
  mergedFormData,
  segmentExtractedMap,
  extraSegmentFormData
) {
  let segments = [];
  try {
    segments = JSON.parse(project?.segments || '[]');
  } catch {
    segments = [];
  }

  if (segments.length <= 1) {
    const year = getEarliestWinNoticeYear(
      files,
      mergedFormData,
      segmentExtractedMap,
      extraSegmentFormData
    );
    if (!year) {
      return { ok: false, error: '缺少有效的中标通知书日期', year: null };
    }
    return { ok: true, year };
  }

  const missing = [];
  for (let i = 0; i < segments.length; i++) {
    const segNo = i + 1;
    const segDate = getSegmentWinNoticeDate(segNo, files, segmentExtractedMap, extraSegmentFormData);
    if (!segDate) {
      missing.push(segments[i]?.name || `标段${segNo}`);
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      error: `以下标段缺少有效的中标通知书日期：${missing.join('、')}`,
      year: null
    };
  }

  const year = getEarliestWinNoticeYear(
    files,
    mergedFormData,
    segmentExtractedMap,
    extraSegmentFormData
  );
  return { ok: true, year };
}

/**
 * 是否造价咨询类项目（造价类没有中标通知书，归档年度另取合同日期）
 * @param {Object} project
 * @param {Object} formData
 * @returns {boolean}
 */
function isCostConsultProject(project, formData) {
  const categoryId = String(project?.category_id || '');
  const categoryCode = String(project?.category_code || project?.categoryCode || '');
  if (categoryId === 'cat_cost' || categoryCode === 'cost') return true;
  try {
    return archiveTemplates.resolveTemplateCode(project || {}, formData || {}) === 'cost_consult';
  } catch {
    return false;
  }
}

/**
 * 解析造价咨询项目归档年度
 * 优先合同签订日期（entrustDate），其次项目创建时间，最后当前年份
 * @param {Object} project
 * @param {Object} formData
 * @returns {string} 4 位年份
 */
function resolveCostArchiveYear(project, formData) {
  const raw = formData && (formData.entrustDate || formData.contractDate);
  const matched = String(raw || '').match(/(?:19|20)\d{2}/);
  if (matched) return matched[0];

  const created = project && project.created_at ? new Date(project.created_at) : null;
  if (created && !Number.isNaN(created.getTime())) {
    return String(created.getFullYear());
  }
  return String(new Date().getFullYear());
}

/**
 * 校验模板必传材料是否齐备
 * - 口径为项目级：任一标段的该目录有文件即视为满足（工可/初设批复本身是项目级文件）
 * - 兜底：确实没有批复的，在同一目录上传说明文件即可通过
 * @param {Object} project
 * @param {Array} files
 * @param {Object} mergedFormData
 * @returns {string[]} 错误文案列表
 */
function validateRequiredMaterials(project, files, mergedFormData) {
  let template = null;
  try {
    template = archiveTemplates.getTemplate(
      archiveTemplates.resolveTemplateCode(project || {}, mergedFormData || {})
    );
  } catch {
    return [];
  }
  if (!template) return [];

  const requiredItems = (template.items || []).filter((it) => it.required);
  if (requiredItems.length === 0) return [];

  const satisfied = new Set();
  for (const file of files || []) {
    const item = archiveTemplates.resolveFolderItem(template, file);
    if (item) satisfied.add(item.key);
  }

  const missing = requiredItems.filter((it) => !satisfied.has(it.key));
  if (missing.length === 0) return [];

  return [
    `缺少必传材料：${missing.map((it) => it.name).join('、')}（确实没有的请在该目录上传说明文件）`
  ];
}

/**
 * 校验归档所需信息是否齐备（本地文件必须存在）
 * @param {Object} project
 * @param {Array} files
 * @param {Object} mergedFormData
 * @param {Object} segmentExtractedMap
 * @param {Array} [extraSegmentFormData]
 * @returns {{ ok: boolean, errors: string[], year: string|null }}
 */
function validateArchiveReadiness(
  project,
  files,
  mergedFormData,
  segmentExtractedMap,
  extraSegmentFormData
) {
  const errors = [];

  if (!project?.region || !String(project.region).trim()) {
    errors.push('所属地域未设置');
  }

  let year = null;
  if (isCostConsultProject(project, mergedFormData)) {
    if (!String(project?.project_no || '').trim()) {
      errors.push('造价项目编号未填写');
    }
    // 造价咨询项目无中标通知书，归档年度取合同签订日期/创建年度
    year = resolveCostArchiveYear(project, mergedFormData);
  } else {
    const winNoticeCheck = validateWinNoticeDateRequirements(
      project,
      files,
      mergedFormData,
      segmentExtractedMap,
      extraSegmentFormData
    );
    if (!winNoticeCheck.ok) {
      errors.push(winNoticeCheck.error || '缺少有效的中标通知书日期');
    }
    year = winNoticeCheck.year;
  }

  errors.push(...validateRequiredMaterials(project, files, mergedFormData));

  // 同一本地路径被多条记录引用，说明暂存文件名冲突（长文件名截断等），
  // 归档搬迁时只有一个物理文件，其余记录会指向不存在的路径。
  const pathOwners = new Map();
  for (const f of files || []) {
    if (!f.local_path) continue;
    const key = String(f.local_path).replace(/\\/g, '/').toLowerCase();
    if (!pathOwners.has(key)) pathOwners.set(key, []);
    pathOwners.get(key).push(f);
  }

  const conflictedIds = new Set();
  for (const group of pathOwners.values()) {
    if (group.length < 2) continue;
    group.forEach((f) => conflictedIds.add(f.id));
    errors.push(
      `以下文件本地路径重复（可能互相覆盖），请重新上传：${group.map((f) => f.file_name).join('、')}`
    );
  }

  const filesWithoutLocal = (files || [])
    .filter((f) => !hasLocalFile(f.local_path) && !conflictedIds.has(f.id));
  if (filesWithoutLocal.length > 0) {
    // 按状态区分提示，避免把「还在转换」误报成「没上传」
    const processing = filesWithoutLocal.filter((f) => PROCESSING_STATUSES.has(f.status));
    const failed = filesWithoutLocal.filter((f) => FAILED_STATUSES.has(f.status));
    const missing = filesWithoutLocal.filter(
      (f) => !PROCESSING_STATUSES.has(f.status) && !FAILED_STATUSES.has(f.status)
    );
    if (processing.length > 0) {
      errors.push(
        `以下文件仍在处理中，请稍候再提交：${processing.map((f) => f.file_name).join('、')}`
      );
    }
    if (failed.length > 0) {
      errors.push(
        `以下文件处理失败，请重试处理：${failed.map((f) => f.file_name).join('、')}`
      );
    }
    if (missing.length > 0) {
      errors.push(
        `以下文件尚未存入本地：${missing.map((f) => f.file_name).join('、')}`
      );
    }
  }

  return { ok: errors.length === 0, errors, year };
}

module.exports = {
  PROCUREMENT_LABELS,
  sanitizePathSegment,
  sanitizeFileName,
  procurementTypeToLabel,
  relativeStaging,
  relativeProjectDir,
  relativeArchive,
  localStagingAbs,
  localArchiveAbs,
  resolveLocalAbs,
  hasLocalFile,
  hasStoredFile,
  buildStagingFileName,
  dedupeArchiveRelPath,
  buildProjectDirName,
  parseWinNoticeDate,
  buildExtractedMaps,
  collectWinNoticeDates,
  getEarliestWinNoticeYear,
  isValidWinNoticeDateValue,
  getSegmentWinNoticeDate,
  validateWinNoticeDateRequirements,
  isCostConsultProject,
  resolveCostArchiveYear,
  validateRequiredMaterials,
  validateArchiveReadiness
};