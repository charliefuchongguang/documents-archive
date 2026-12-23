/**
 * 财务流水服务（项目看板 · 财务数据）
 * - finance_flows 只追加不覆盖；录错走冲正（负数条目关联原流水）
 * - 金额统一以「分」整数存储：1 万元 = 1,000,000 分
 * - 保证金单列：不进收入也不进成本；支持退付（flow_type=refund）
 * - 费用类别字典 finance_categories：6 类已定，可扩展
 */
const crypto = require('crypto');
const { getDatabase } = require('../database/init');

const FLOW_TYPES = {
  INVOICE: 'invoice', // 开票
  RECEIPT: 'receipt', // 到账
  COST: 'cost',       // 成本
  REFUND: 'refund'    // 保证金退付
};

const FLOW_TYPE_LABELS = {
  invoice: '开票',
  receipt: '到账',
  cost: '成本',
  refund: '退付'
};

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

function toCents(wan) {
  const n = Number(wan);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 1000000);
}

function toCentsFromYuan(yuan) {
  const n = Number(yuan);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function fromCents(cents) {
  const n = Number(cents) || 0;
  return Number((n / 1000000).toFixed(4));
}

function todayStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function normalizeDateStr(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  return '';
}

function mapCategory(row) {
  return {
    key: row.key,
    name: row.name,
    flowTypes: String(row.flow_types || '').split(',').map((s) => s.trim()).filter(Boolean),
    summaryScope: row.summary_scope || 'income',
    sortOrder: Number(row.sort_order) || 0,
    enabled: !!row.enabled
  };
}

function getCategories({ enabledOnly = false } = {}) {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM finance_categories ORDER BY sort_order, key').all();
  const list = rows.map(mapCategory);
  return enabledOnly ? list.filter((c) => c.enabled) : list;
}

function mapFlow(row, categoryMap) {
  const cat = categoryMap ? categoryMap[row.category_key] : null;
  return {
    id: row.id,
    projectId: row.project_id,
    flowType: row.flow_type,
    flowTypeLabel: FLOW_TYPE_LABELS[row.flow_type] || row.flow_type,
    categoryKey: row.category_key,
    categoryName: cat ? cat.name : row.category_key,
    summaryScope: cat ? cat.summaryScope : '',
    amountCents: Number(row.amount_cents) || 0,
    amountYuan: Number((Number(row.amount_cents) / 100).toFixed(2)),
    amountWan: fromCents(row.amount_cents),
    occurDate: row.occur_date,
    remark: row.remark || '',
    reversalOf: row.reversal_of || '',
    reversedBy: row.reversed_by || '',
    isReversal: !!row.reversal_of,
    isReversed: !!row.reversed_by,
    createdBy: row.created_by || '',
    createdByName: row.created_by_name || '',
    createdAt: row.created_at
  };
}

function listFlows(projectId, { year, month } = {}) {
  const db = getDb();
  const catMap = Object.fromEntries(getCategories().map((c) => [c.key, c]));
  const conditions = ['project_id = ?'];
  const params = [projectId];
  if (year) {
    conditions.push("substr(occur_date, 1, 4) = ?");
    params.push(String(year));
  }
  if (month) {
    conditions.push("substr(occur_date, 6, 2) = ?");
    params.push(String(month).padStart(2, '0'));
  }
  const rows = db.prepare(`
    SELECT * FROM finance_flows
    WHERE ${conditions.join(' AND ')}
    ORDER BY occur_date DESC, created_at DESC
  `).all(...params);
  return rows.map((r) => mapFlow(r, catMap));
}

/**
 * 从流水计算汇总（按费用类别 × 发生类型）
 * @param {Array} flows - mapFlow 后的流水（可含冲正负数条目）
 */
function summarizeFlows(flows) {
  const categories = getCategories();
  const incomeByCategory = {};
  const costByCategory = {};
  for (const c of categories) {
    if (c.summaryScope === 'income') {
      incomeByCategory[c.key] = { key: c.key, name: c.name, invoiceCents: 0, receiptCents: 0 };
    } else if (c.summaryScope === 'cost') {
      costByCategory[c.key] = { key: c.key, name: c.name, costCents: 0 };
    } else if (c.summaryScope === 'auto') {
      incomeByCategory[c.key] = { key: c.key, name: c.name, invoiceCents: 0, receiptCents: 0 };
      costByCategory[c.key] = { key: c.key, name: c.name, costCents: 0 };
    }
  }
  const summary = {
    income: { invoiceCents: 0, receiptCents: 0, byCategory: incomeByCategory },
    cost: { costCents: 0, byCategory: costByCategory },
    deposit: { receivedCents: 0, refundedCents: 0, pendingCents: 0 },
    flowCount: 0,
    lastOccurDate: ''
  };
  const autoKeys = new Set(categories.filter((c) => c.summaryScope === 'auto').map((c) => c.key));
  const singleKeys = new Set(categories.filter((c) => c.summaryScope === 'single').map((c) => c.key));

  for (const f of flows || []) {
    const cents = Number(f.amountCents) || 0;
    if (!cents) continue;
    summary.flowCount += 1;
    if (f.occurDate && f.occurDate > summary.lastOccurDate) summary.lastOccurDate = f.occurDate;
    const catKey = f.categoryKey;

    if (singleKeys.has(catKey)) {
      if (f.flowType === 'receipt') summary.deposit.receivedCents += cents;
      else if (f.flowType === 'refund') summary.deposit.refundedCents += cents;
      continue;
    }
    // 其他（auto）：成本类型进成本，其余进收入
    if (autoKeys.has(catKey)) {
      if (f.flowType === 'cost') {
        summary.cost.costCents += cents;
        summary.cost.byCategory[catKey].costCents += cents;
      } else if (f.flowType === 'invoice') {
        summary.income.invoiceCents += cents;
        summary.income.byCategory[catKey].invoiceCents += cents;
      } else if (f.flowType === 'receipt') {
        summary.income.receiptCents += cents;
        summary.income.byCategory[catKey].receiptCents += cents;
      }
      continue;
    }
    const cat = categories.find((c) => c.key === catKey);
    if (!cat) continue;
    if (cat.summaryScope === 'income') {
      if (f.flowType === 'invoice') {
        summary.income.invoiceCents += cents;
        if (summary.income.byCategory[catKey]) summary.income.byCategory[catKey].invoiceCents += cents;
      } else if (f.flowType === 'receipt') {
        summary.income.receiptCents += cents;
        if (summary.income.byCategory[catKey]) summary.income.byCategory[catKey].receiptCents += cents;
      }
    } else if (cat.summaryScope === 'cost') {
      if (f.flowType === 'cost') {
        summary.cost.costCents += cents;
        if (summary.cost.byCategory[catKey]) summary.cost.byCategory[catKey].costCents += cents;
      }
    }
  }
  summary.deposit.pendingCents = summary.deposit.receivedCents - summary.deposit.refundedCents;
  return summary;
}

function getProjectFinance(projectId) {
  const flows = listFlows(projectId);
  return { summary: summarizeFlows(flows), flows };
}

/**
 * 新增一笔流水（只追加；不提供修改/删除）
 */
function createFlow({ projectId, flowType, categoryKey, amountWan, amountYuan, occurDate, remark = '', user = {} }) {
  const db = getDb();
  const type = String(flowType || '').trim();
  if (!Object.values(FLOW_TYPES).includes(type)) {
    throw Object.assign(new Error('发生类型无效'), { status: 400 });
  }
  const cat = getCategories().find((c) => c.key === String(categoryKey || '').trim());
  if (!cat || !cat.enabled) {
    throw Object.assign(new Error('费用类别无效'), { status: 400 });
  }
  if (!cat.flowTypes.includes(type)) {
    throw Object.assign(new Error(`费用类别「${cat.name}」不适用于${FLOW_TYPE_LABELS[type] || type}`), { status: 400 });
  }
  const hasYuan = amountYuan !== undefined && amountYuan !== null && String(amountYuan).trim() !== '';
  const cents = hasYuan ? toCentsFromYuan(amountYuan) : toCents(amountWan);
  if (cents === null || cents <= 0) {
    throw Object.assign(new Error('金额必须为大于 0 的数字'), { status: 400 });
  }
  const dateStr = normalizeDateStr(occurDate || todayStr());
  if (!dateStr) {
    throw Object.assign(new Error('发生日期格式无效（YYYY-MM-DD）'), { status: 400 });
  }
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!project) throw Object.assign(new Error('项目不存在'), { status: 404 });

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO finance_flows (id, project_id, flow_type, category_key, amount_cents, occur_date, remark, created_by, created_by_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, projectId, type, cat.key, cents, dateStr, String(remark || '').trim().slice(0, 500), user.userid || '', user.name || '');

  const catMap = Object.fromEntries(getCategories().map((c) => [c.key, c]));
  return mapFlow(db.prepare('SELECT * FROM finance_flows WHERE id = ?').get(id), catMap);
}

/**
 * 冲正一笔流水：生成负数冲正条目并标记原流水已冲正
 */
function reverseFlow(flowId, { remark = '', occurDate, user = {} } = {}) {
  const db = getDb();
  const reason = String(remark || '').trim();
  if (!reason) throw Object.assign(new Error('冲正必须填写原因'), { status: 400 });
  const original = db.prepare('SELECT * FROM finance_flows WHERE id = ?').get(flowId);
  if (!original) throw Object.assign(new Error('流水不存在'), { status: 404 });
  if (original.reversed_by) throw Object.assign(new Error('该流水已被冲正'), { status: 409 });
  if (original.reversal_of) throw Object.assign(new Error('冲正条目不可再次冲正'), { status: 400 });

  const id = crypto.randomUUID();
  const dateStr = normalizeDateStr(occurDate || todayStr()) || todayStr();
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO finance_flows (id, project_id, flow_type, category_key, amount_cents, occur_date, remark, reversal_of, created_by, created_by_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, original.project_id, original.flow_type, original.category_key,
      -Math.abs(Number(original.amount_cents) || 0), dateStr,
      `冲正：${reason}`.slice(0, 500), original.id, user.userid || '', user.name || ''
    );
    db.prepare('UPDATE finance_flows SET reversed_by = ? WHERE id = ?').run(id, original.id);
  });
  tx();
  const catMap = Object.fromEntries(getCategories().map((c) => [c.key, c]));
  return {
    originalId: original.id,
    reversal: mapFlow(db.prepare('SELECT * FROM finance_flows WHERE id = ?').get(id), catMap)
  };
}

const VALID_FLOW_TYPES = ['invoice', 'receipt', 'cost', 'refund'];
const VALID_SCOPES = ['income', 'cost', 'single', 'auto'];

function normalizeCategoryInput({ name, flowTypes, summaryScope, sortOrder, enabled }) {
  const nm = String(name || '').trim();
  if (!nm) throw Object.assign(new Error('费用类别名称不能为空'), { status: 400 });
  const types = (Array.isArray(flowTypes) ? flowTypes : String(flowTypes || '').split(','))
    .map((t) => String(t).trim()).filter(Boolean);
  if (types.length === 0 || types.some((t) => !VALID_FLOW_TYPES.includes(t))) {
    throw Object.assign(new Error('适用发生类型无效（invoice/receipt/cost/refund）'), { status: 400 });
  }
  const scope = String(summaryScope || 'income').trim();
  if (!VALID_SCOPES.includes(scope)) {
    throw Object.assign(new Error('汇总口径无效（income/cost/single/auto）'), { status: 400 });
  }
  return {
    name: nm,
    flowTypes: types.join(','),
    summaryScope: scope,
    sortOrder: Number.isFinite(Number(sortOrder)) ? Number(sortOrder) : 0,
    enabled: enabled === false || enabled === 0 || enabled === '0' ? 0 : 1
  };
}

function createCategory(data) {
  const db = getDb();
  const input = normalizeCategoryInput(data || {});
  let key = String(data && data.key || '').trim();
  if (!key) key = 'cat_' + crypto.randomUUID().slice(0, 8);
  const exists = db.prepare('SELECT key FROM finance_categories WHERE key = ?').get(key);
  if (exists) throw Object.assign(new Error('费用类别 key 已存在'), { status: 409 });
  db.prepare(`
    INSERT INTO finance_categories (key, name, flow_types, summary_scope, sort_order, enabled)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(key, input.name, input.flowTypes, input.summaryScope, input.sortOrder, input.enabled);
  return getCategories().find((c) => c.key === key);
}

function updateCategory(key, patch) {
  const db = getDb();
  const current = getCategories().find((c) => c.key === key);
  if (!current) throw Object.assign(new Error('费用类别不存在'), { status: 404 });
  const merged = normalizeCategoryInput({
    name: patch && patch.name !== undefined ? patch.name : current.name,
    flowTypes: patch && patch.flowTypes !== undefined ? patch.flowTypes : current.flowTypes,
    summaryScope: patch && patch.summaryScope !== undefined ? patch.summaryScope : current.summaryScope,
    sortOrder: patch && patch.sortOrder !== undefined ? patch.sortOrder : current.sortOrder,
    enabled: patch && patch.enabled !== undefined ? patch.enabled : current.enabled
  });
  db.prepare(`
    UPDATE finance_categories SET name = ?, flow_types = ?, summary_scope = ?, sort_order = ?, enabled = ?, updated_at = datetime('now')
    WHERE key = ?
  `).run(merged.name, merged.flowTypes, merged.summaryScope, merged.sortOrder, merged.enabled, key);
  return getCategories().find((c) => c.key === key);
}

function deleteCategory(key) {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM finance_flows WHERE category_key = ?').get(key);
  if (Number(row?.cnt) > 0) {
    throw Object.assign(new Error('该费用类别已被流水使用，不能删除（可停用）'), { status: 409 });
  }
  const info = db.prepare('DELETE FROM finance_categories WHERE key = ?').run(key);
  if (!info.changes) throw Object.assign(new Error('费用类别不存在'), { status: 404 });
  return { success: true };
}

module.exports = {
  FLOW_TYPES,
  FLOW_TYPE_LABELS,
  toCents,
  fromCents,
  todayStr,
  normalizeDateStr,
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listFlows,
  summarizeFlows,
  getProjectFinance,
  createFlow,
  reverseFlow
};
