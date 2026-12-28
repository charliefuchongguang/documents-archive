/**
 * 项目主数据展示字段构建（纯函数）
 * 有效值 = 部门负责人覆盖值（若有）优先，否则来自归档提取的 form_data
 */
const { EDITABLE_FIELDS, EDITABLE_KEY_SET } = require('../database/projectMasterDao');

function formValue(formData, key) {
  if (!formData) return '';
  const cell = formData[key];
  if (cell && typeof cell === 'object' && 'value' in cell) return cell.value == null ? '' : cell.value;
  return cell == null ? '' : cell;
}

const TEXT_KEYS = ['clientUnit', 'projectManager', 'techManager'];
const NUMBER_KEYS = ['totalInvestment', 'contractAmount', 'entrustAmount', 'bidDocumentFee'];

/**
 * 构建项目主数据视图
 * @param {object} item 基础项目项（projectNo/name/categoryName/companyLabel/region/departmentName/archiveStatus）
 * @param {object} formData 归档合并表单数据
 * @param {object} overrides 部门负责人覆盖字段
 * @param {{ segments?: Array, totals?: Object, legacyGlobalFees?: Object|null }} [segmentInfo] 分标段信息（金额单位为元）
 */
function buildMasterFields(item, formData, overrides, segmentInfo) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(ov, key);
  const effective = (key) => (has(key) ? ov[key] : formValue(formData, key));

  const master = {
    projectNo: item.projectNo || '',
    projectName: item.name || '',
    categoryName: item.categoryName || '',
    companyName: item.companyLabel || '',
    region: item.region || '',
    departmentName: item.departmentName || '',
    clientUnit: has('clientUnit')
      ? String(ov.clientUnit == null ? '' : ov.clientUnit)
      : String(formValue(formData, 'clientUnit') || formValue(formData, 'tenderUnit') || ''),
    projectManager: String(effective('projectManager') == null ? '' : effective('projectManager')),
    techManager: String(effective('techManager') == null ? '' : effective('techManager')),
    totalInvestment: effective('totalInvestment'),
    contractAmount: effective('contractAmount'),
    entrustAmount: effective('entrustAmount'),
    bidDocumentFee: effective('bidDocumentFee'),
    archiveStatus: item.archiveStatus || ''
  };
  master.overriddenFields = Object.keys(ov).filter((k) => EDITABLE_KEY_SET.has(k));

  const info = segmentInfo && typeof segmentInfo === 'object' ? segmentInfo : {};
  master.segments = Array.isArray(info.segments) ? info.segments : [];
  master.totals = info.totals && typeof info.totals === 'object'
    ? info.totals
    : { winAmount: null, bidDocumentFee: null, contractAmount: null };
  master.legacyGlobalFees = info.legacyGlobalFees || null;
  return master;
}

/** 主数据快照对比/展示用字段定义 */
function getMasterEditableFields() {
  return EDITABLE_FIELDS.map((f) => ({ ...f }));
}

module.exports = { formValue, buildMasterFields, getMasterEditableFields, TEXT_KEYS, NUMBER_KEYS };
