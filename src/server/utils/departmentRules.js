/**
 * 地域/分类 → 部门 规则解析
 *
 * 规则来源：department_rules 表
 * - scope_type='category'：按项目业务分类（如 cost → 造价部），优先级高于 region
 * - scope_type='region'：按省份全称（如 山西省 → 三部）
 * - 中交咨询合同（company='zjgc'）固定走「中交咨询」规则（category 规则 cost）
 * - 未命中任何规则的省份/项目：返回 null，仅特权用户可见
 */
const COMPANY_CODES = {
  ZJJS: 'zjjs', // 北京中交建设工程咨询有限公司（中交建设）：招标代理 + 咨询
  ZJGC: 'zjgc'  // 北京中交工程咨询有限公司（中交咨询）：造价咨询
};

const COMPANY_OPTIONS = [
  { code: COMPANY_CODES.ZJJS, label: '中交建设' },
  { code: COMPANY_CODES.ZJGC, label: '中交咨询' }
];

const COMPANY_LABELS = {
  [COMPANY_CODES.ZJJS]: '中交建设',
  [COMPANY_CODES.ZJGC]: '中交咨询'
};

const DEPARTMENT_SEEDS = [
  { id: 'dept_biz_1', name: '一部', description: '招标代理/咨询 业务一部', sortOrder: 10 },
  { id: 'dept_biz_2', name: '二部', description: '招标代理/咨询 业务二部', sortOrder: 20 },
  { id: 'dept_biz_3', name: '三部', description: '招标代理/咨询 业务三部', sortOrder: 30 },
  { id: 'dept_biz_4', name: '四部', description: '招标代理/咨询 业务四部', sortOrder: 40 },
  { id: 'dept_cost', name: '造价部', description: '造价咨询部（中交咨询）', sortOrder: 50 }
];

/** 省份 → 部门 初始规则（省份全称，与 PROVINCES 一致） */
const REGION_RULE_SEEDS = [
  { province: '黑龙江省', departmentId: 'dept_biz_1' },
  { province: '山东省', departmentId: 'dept_biz_1' },
  { province: '新疆维吾尔自治区', departmentId: 'dept_biz_2' },
  { province: '青海省', departmentId: 'dept_biz_2' },
  { province: '山西省', departmentId: 'dept_biz_3' },
  { province: '湖北省', departmentId: 'dept_biz_3' },
  { province: '湖南省', departmentId: 'dept_biz_4' },
  { province: '贵州省', departmentId: 'dept_biz_4' }
];

/** 分类 → 部门 初始规则 */
const CATEGORY_RULE_SEEDS = [
  { categoryCode: 'cost', departmentId: 'dept_cost' }
];

function getDb() {
  const { getDatabase } = require('../database/init');
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

/**
 * 读取全部规则
 * @returns {Array<{id, scopeType, scopeValue, departmentId, departmentName}>}
 */
function getRules() {
  const db = getDb();
  const rows = db.prepare(`
    SELECT r.id, r.scope_type, r.scope_value, r.department_id, d.name AS department_name
    FROM department_rules r
    LEFT JOIN departments d ON d.id = r.department_id
    ORDER BY CASE r.scope_type WHEN 'category' THEN 0 ELSE 1 END, r.scope_value
  `).all();
  return rows.map((r) => ({
    id: r.id,
    scopeType: r.scope_type,
    scopeValue: r.scope_value,
    departmentId: r.department_id,
    departmentName: r.department_name || ''
  }));
}

function findRule(scopeType, scopeValue) {
  if (!scopeType || !scopeValue) return null;
  const db = getDb();
  return db.prepare(`
    SELECT id, scope_type, scope_value, department_id
    FROM department_rules
    WHERE scope_type = ? AND scope_value = ?
  `).get(scopeType, scopeValue) || null;
}

/**
 * 解析项目/合同的部门归属
 * @param {{ categoryCode?: string, region?: string, company?: string }} params
 * @returns {string|null} department_id 或 null（未映射）
 */
function resolveDepartmentId({ categoryCode = '', region = '', company = '' } = {}) {
  // 中交咨询合同：固定走造价/category 规则
  if (company === COMPANY_CODES.ZJGC) {
    const costRule = findRule('category', 'cost');
    return costRule ? costRule.department_id : null;
  }
  const cat = String(categoryCode || '').trim().toLowerCase();
  if (cat) {
    const catRule = findRule('category', cat);
    if (catRule) return catRule.department_id;
  }
  const prov = String(region || '').trim();
  if (prov) {
    const regionRule = findRule('region', prov);
    if (regionRule) return regionRule.department_id;
  }
  return null;
}

/**
 * 解析项目的部门归属（项目记录可只带 category_id）
 * @param {Object} project
 * @returns {string|null}
 */
function resolveProjectDepartmentId(project) {
  if (!project) return null;
  let categoryCode = project.category_code || project.categoryCode || '';
  const categoryId = project.category_id || project.categoryId || '';
  if (!categoryCode && categoryId) {
    try {
      const db = getDb();
      const row = db.prepare('SELECT code FROM project_categories WHERE id = ?').get(categoryId);
      categoryCode = row?.code || '';
    } catch {
      categoryCode = '';
    }
  }
  const region = project.region || '';
  const company = project.company || '';
  return resolveDepartmentId({ categoryCode, region, company });
}

/**
 * 解析合同的部门归属
 * @param {Object} contract
 * @returns {string|null}
 */
function resolveContractDepartmentId(contract) {
  if (!contract) return null;
  const company = contract.company || contract.fields?.company || '';
  const province = contract.province || '';
  if (company === COMPANY_CODES.ZJGC) {
    return resolveDepartmentId({ company, categoryCode: 'cost' });
  }
  if (company === COMPANY_CODES.ZJJS) {
    return resolveDepartmentId({ region: province });
  }
  // 旧数据：按 department_id 兜底
  if (contract.departmentId || contract.department_id) {
    return contract.departmentId || contract.department_id;
  }
  return null;
}

function getUserDepartmentId(userId) {
  if (!userId) return '';
  const db = getDb();
  const row = db.prepare('SELECT department_id FROM users WHERE id = ?').get(userId);
  return row?.department_id || '';
}

/**
 * 某部门可见的规则集合（用于列表 SQL 过滤）
 * @param {string} departmentId
 */
function getDepartmentRuleScope(departmentId) {
  const rules = getRules();
  const ownCategoryValues = rules
    .filter((r) => r.scopeType === 'category' && r.departmentId === departmentId)
    .map((r) => r.scopeValue);
  const otherCategoryValues = rules
    .filter((r) => r.scopeType === 'category' && r.departmentId !== departmentId)
    .map((r) => r.scopeValue);
  const ownRegions = rules
    .filter((r) => r.scopeType === 'region' && r.departmentId === departmentId)
    .map((r) => r.scopeValue);
  return { ownCategoryValues, otherCategoryValues, ownRegions };
}

/**
 * 项目列表可见范围 SQL 条件（别名：p=projects，c=project_categories）
 * @param {string} departmentId
 * @returns {{ sql: string, params: unknown[] }}
 */
function buildProjectVisibilityRule(departmentId) {
  const { ownCategoryValues, otherCategoryValues, ownRegions } = getDepartmentRuleScope(departmentId);
  const parts = [];
  const params = [];

  if (ownCategoryValues.length > 0) {
    parts.push(`COALESCE(c.code, 'tender') IN (${ownCategoryValues.map(() => '?').join(', ')})`);
    params.push(...ownCategoryValues);
  }
  if (ownRegions.length > 0) {
    const regionPh = ownRegions.map(() => '?').join(', ');
    if (otherCategoryValues.length > 0) {
      const otherPh = otherCategoryValues.map(() => '?').join(', ');
      parts.push(`(COALESCE(c.code, 'tender') NOT IN (${otherPh}) AND p.region IN (${regionPh}))`);
      params.push(...otherCategoryValues, ...ownRegions);
    } else {
      parts.push(`p.region IN (${regionPh})`);
      params.push(...ownRegions);
    }
  }
  if (parts.length === 0) return { sql: '1 = 0', params: [] };
  return { sql: `(${parts.join(' OR ')})`, params };
}

/**
 * 合同列表可见范围 SQL 条件（别名：c=contracts）
 * - 历史导入合同（company/province/department_id 全空）全员可见（保持旧行为）
 * - 新合同：zjgc → 拥有 cost 分类规则的部门；zjjs → 省份命中本部门 region 规则的可见
 * @param {string} departmentId
 * @returns {{ sql: string, params: unknown[] }}
 */
function buildContractVisibilityRule(departmentId) {
  const { ownCategoryValues, ownRegions } = getDepartmentRuleScope(departmentId);
  const legacy = "((c.company IS NULL OR TRIM(c.company) = '') AND (c.province IS NULL OR TRIM(c.province) = '') AND (c.department_id IS NULL OR TRIM(c.department_id) = ''))";
  const parts = [legacy];
  const params = [];

  if (ownCategoryValues.includes('cost')) {
    parts.push("c.company = 'zjgc'");
  }
  if (ownRegions.length > 0) {
    parts.push(`(c.company = 'zjjs' AND c.province IN (${ownRegions.map(() => '?').join(', ')}))`);
    params.push(...ownRegions);
  }
  return { sql: `(${parts.join(' OR ')})`, params };
}

module.exports = {
  COMPANY_CODES,
  COMPANY_OPTIONS,
  COMPANY_LABELS,
  DEPARTMENT_SEEDS,
  REGION_RULE_SEEDS,
  CATEGORY_RULE_SEEDS,
  getRules,
  findRule,
  resolveDepartmentId,
  resolveProjectDepartmentId,
  resolveContractDepartmentId,
  getUserDepartmentId,
  getDepartmentRuleScope,
  buildProjectVisibilityRule,
  buildContractVisibilityRule
};
