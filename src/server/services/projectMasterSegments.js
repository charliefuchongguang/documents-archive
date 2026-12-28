/**
 * 项目主数据 - 分标段信息组装（中标单位 / 中标金额 / 标书款 / 咨询费/代理费）
 * - 内部存储口径沿用系统既有「万元」（form_data / archives / overrides）
 * - 主数据展示/编辑口径统一为「元」
 */
const dao = require('../database/dao');
const archiveDao = require('../database/archiveDao');
const projectMasterDao = require('../database/projectMasterDao');
const storagePaths = require('../utils/storagePaths');

const WAN_TO_YUAN = 10000;

function parseJsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }
  return {};
}

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function toNumberOrNull(value) {
  if (isBlank(value)) return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function round6(value) {
  return Math.round(Number(value) * 1e6) / 1e6;
}

function wanToYuan(value) {
  const n = toNumberOrNull(value);
  if (n === null) return null;
  return round2(n * WAN_TO_YUAN);
}

function yuanToWan(value) {
  const n = toNumberOrNull(value);
  if (n === null) return null;
  return round6(n / WAN_TO_YUAN);
}

/** 解析项目标段配置：<=1 个标段按单标段处理（segmentNo 固定为 1） */
function parseSegmentsConfig(project) {
  let cfg = [];
  try {
    const parsed = JSON.parse((project && project.segments) || '[]');
    if (Array.isArray(parsed)) cfg = parsed;
  } catch { cfg = []; }
  if (cfg.length <= 1) {
    return {
      multi: false,
      segments: [{ segmentNo: 1, segmentName: (cfg[0] && cfg[0].name) || '' }]
    };
  }
  return {
    multi: true,
    segments: cfg.map((seg, idx) => ({
      segmentNo: idx + 1,
      segmentName: (seg && seg.name) || `标段${idx + 1}`
    }))
  };
}

/**
 * 收集各标段基础值（万元口径）
 * 来源优先级：archives 分标段 form_data → merged_data.segment_form_data → 分标段提取结果 → 单标段回退全局
 * @param {Object} project
 * @param {{ mergedData?: Object, files?: Array }} [ctx]
 */
function collectBaseSegments(project, ctx = {}) {
  const projectId = project.id;
  const mergedData = ctx.mergedData !== undefined ? ctx.mergedData : dao.getMergedData(projectId);
  const formData = parseJsonObject(mergedData && mergedData.form_data);
  const mergedSegs = Array.isArray(mergedData && mergedData.segment_form_data)
    ? mergedData.segment_form_data
    : [];

  let files = ctx.files;
  if (!Array.isArray(files)) {
    try { files = dao.getFilesByProject(projectId) || []; } catch { files = []; }
  }
  let globalExtracted = {};
  let segmentExtractedMap = {};
  try {
    const maps = storagePaths.buildExtractedMaps(files);
    globalExtracted = maps.globalExtracted || {};
    segmentExtractedMap = maps.segmentExtractedMap || {};
  } catch { /* 忽略提取结果解析失败 */ }

  const archiveMap = {};
  try {
    const rows = archiveDao.getArchivesByProject(projectId) || [];
    for (const row of rows) {
      const parsedForm = parseJsonObject(row.form_data);
      archiveMap[String(row.segment_no == null ? 0 : row.segment_no)] = parsedForm;
    }
  } catch { /* 归档表尚未创建或查询失败时忽略 */ }

  const config = parseSegmentsConfig(project);
  const pickText = (sources, key) => {
    for (const src of sources) {
      if (src && !isBlank(src[key])) return String(src[key]).trim();
    }
    return '';
  };
  const pickNumber = (sources, key) => {
    for (const src of sources) {
      if (src && !isBlank(src[key])) {
        const n = toNumberOrNull(src[key]);
        if (n !== null) return n;
      }
    }
    return null;
  };

  const segments = config.segments.map((seg) => {
    const segNo = seg.segmentNo;
    const archived = config.multi
      ? archiveMap[String(segNo)]
      : (archiveMap['0'] || archiveMap['1']);
    const mergedItem = mergedSegs[segNo - 1];
    const mergedSegForm = mergedItem && typeof mergedItem === 'object'
      ? (mergedItem.formData && typeof mergedItem.formData === 'object' ? mergedItem.formData : mergedItem)
      : null;
    const extractedSeg = segmentExtractedMap[segNo] || null;
    const sources = [archived, mergedSegForm, extractedSeg];
    if (!config.multi) sources.push(formData, globalExtracted);
    return {
      segmentNo: segNo,
      segmentName: seg.segmentName,
      base: {
        winUnit: pickText(sources, 'winUnit'),
        winAmount: pickNumber(sources, 'winAmount'),
        bidDocumentFee: pickNumber(sources, 'bidDocumentFee'),
        contractAmount: pickNumber(sources, 'contractAmount')
      }
    };
  });

  return { multi: config.multi, segments, formData };
}

/**
 * 将分标段覆盖值叠加到 segment_form_data（[{name, formData}] 或纯对象数组），返回新对象不修改入参
 */
function applySegmentOverridesToSegmentFormData(segmentOverrides, segmentFormData) {
  if (!Array.isArray(segmentFormData)) return segmentFormData;
  const overrides = segmentOverrides && typeof segmentOverrides === 'object' ? segmentOverrides : {};
  return segmentFormData.map((item, idx) => {
    const ov = overrides[String(idx + 1)];
    if (!ov || typeof ov !== 'object') return item;
    if (item && typeof item === 'object' && item.formData && typeof item.formData === 'object') {
      return { ...item, formData: { ...item.formData, ...ov } };
    }
    if (item && typeof item === 'object') {
      return { ...item, ...ov };
    }
    return item;
  });
}

/** 将某标段的覆盖值叠加到 formData（单标段 / 归档段数据使用） */
function applySegmentOverridesToFormData(segmentOverrides, formData, segmentNo = 1) {
  const base = formData && typeof formData === 'object' && !Array.isArray(formData) ? formData : {};
  const overrides = segmentOverrides && typeof segmentOverrides === 'object' ? segmentOverrides : {};
  const ov = overrides[String(segmentNo)];
  if (!ov || typeof ov !== 'object') return { ...base };
  return { ...base, ...ov };
}

function sumOrNull(values) {
  let has = false;
  let sum = 0;
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    has = true;
    sum += n;
  }
  return has ? round2(sum) : null;
}

/**
 * 组装主数据分标段展示结构（金额单位：元）
 * @param {Object} project
 * @param {{ mergedData?: Object, files?: Array, formData?: Object, globalOverrides?: Object, segmentOverrides?: Object }} [ctx]
 */
function buildMasterSegments(project, ctx = {}) {
  const mergedData = ctx.mergedData !== undefined ? ctx.mergedData : dao.getMergedData(project.id);
  const info = collectBaseSegments(project, { mergedData, files: ctx.files });
  const segmentOverrides = ctx.segmentOverrides !== undefined
    ? ctx.segmentOverrides
    : projectMasterDao.getSegmentOverrides(project.id);
  const globalOverrides = ctx.globalOverrides !== undefined
    ? ctx.globalOverrides
    : projectMasterDao.getOverrides(project.id);
  const formData = ctx.formData !== undefined ? ctx.formData : info.formData;

  const keys = projectMasterDao.SEGMENT_EDITABLE_KEYS;
  const segments = info.segments.map((seg) => {
    const base = seg.base;
    const ov = (segmentOverrides && typeof segmentOverrides[String(seg.segmentNo)] === 'object' && segmentOverrides[String(seg.segmentNo)]) || {};
    const overriddenFields = keys.filter((k) => Object.prototype.hasOwnProperty.call(ov, k));
    const effectiveText = (key) => (
      Object.prototype.hasOwnProperty.call(ov, key)
        ? (ov[key] === null || ov[key] === undefined ? '' : String(ov[key]).trim())
        : base[key]
    );
    const effectiveWan = (key) => {
      if (Object.prototype.hasOwnProperty.call(ov, key)) return toNumberOrNull(ov[key]);
      // 单标段：原项目级全局费用作为兼容兜底
      if (!info.multi && globalOverrides && Object.prototype.hasOwnProperty.call(globalOverrides, key)) {
        return toNumberOrNull(globalOverrides[key]);
      }
      return toNumberOrNull(base[key]);
    };
    return {
      segmentNo: seg.segmentNo,
      segmentName: seg.segmentName,
      winUnit: effectiveText('winUnit'),
      winAmount: wanToYuan(base.winAmount),
      bidDocumentFee: wanToYuan(effectiveWan('bidDocumentFee')),
      contractAmount: wanToYuan(effectiveWan('contractAmount')),
      overriddenFields
    };
  });

  const totals = {
    winAmount: sumOrNull(segments.map((s) => s.winAmount)),
    bidDocumentFee: sumOrNull(segments.map((s) => s.bidDocumentFee)),
    contractAmount: sumOrNull(segments.map((s) => s.contractAmount))
  };

  // 多标段历史项目：原项目级标书款/咨询费只作参考提示，不自动分摊
  let legacyGlobalFees = null;
  if (info.multi) {
    const readGlobal = (key) => {
      if (globalOverrides && Object.prototype.hasOwnProperty.call(globalOverrides, key)) return globalOverrides[key];
      return formData ? formData[key] : null;
    };
    const contractAmount = wanToYuan(readGlobal('contractAmount'));
    const bidDocumentFee = wanToYuan(readGlobal('bidDocumentFee'));
    if (contractAmount !== null || bidDocumentFee !== null) {
      legacyGlobalFees = { contractAmount, bidDocumentFee };
    }
  }

  return { multi: info.multi, segments, totals, legacyGlobalFees };
}

module.exports = {
  WAN_TO_YUAN,
  round2,
  round6,
  wanToYuan,
  yuanToWan,
  parseSegmentsConfig,
  collectBaseSegments,
  applySegmentOverridesToSegmentFormData,
  applySegmentOverridesToFormData,
  buildMasterSegments
};
