/**
 * 项目看板服务：只读投影
 * - 项目主数据来自归档（projects + 提取字段）
 * - 节点进度由归档材料推导（招标代理 7 节点；造价/咨询模板待定）
 * - 财务数据来自 financeService 流水汇总
 * - 回款条款取自项目归档合同提取字段（项目侧为准，与合同台账独立）
 */
const dao = require('../database/dao');
const projectMasterSegments = require('./projectMasterSegments');
const userMgmtDao = require('../database/userMgmtDao');
const departmentRules = require('../utils/departmentRules');
const archiveTemplates = require('../config/archiveTemplates');
const financeService = require('./financeService');
const projectMasterDao = require('../database/projectMasterDao');
const { buildMasterFields } = require('./projectMasterFields');

const TENDER_NODE_DEFS = [
  { key: 'apply_no', label: '申请项目编号' },
  { key: 'preparation', label: '前期工作' },
  { key: 'announce', label: '发公告' },
  { key: 'bid_open', label: '开标 / 评标' },
  { key: 'candidate_public', label: '中标候选人公示' },
  { key: 'win_notice', label: '中标通知书' },
  { key: 'payment', label: '回款' }
];

const VALID_FILE_STATUSES = ['success', 'done', 'uploaded'];

function parseExtracted(file) {
  if (!file) return {};
  let data = file.extracted_data !== undefined ? file.extracted_data : file.extracted;
  if (!data) return {};
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return {}; }
  }
  return data && typeof data === 'object' ? data : {};
}

function normalizeDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2}))?/);
  if (!m) return '';
  const y = m[1];
  const mo = String(m[2]).padStart(2, '0');
  const d = m[3] ? String(m[3]).padStart(2, '0') : '01';
  return `${y}-${mo}-${d}`;
}

function fileDate(file) {
  const raw = file.updated_at || file.updatedAt || file.created_at || file.createdAt || '';
  return String(raw).slice(0, 10);
}

function isReadyFile(file) {
  return !!file && VALID_FILE_STATUSES.includes(String(file.status || ''));
}

function earliestDate(dates) {
  const list = dates.filter(Boolean).sort();
  return list.length > 0 ? list[0] : '';
}

function addDays(dateStr, days) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function todayDateStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 读取看板配置（节点模板 / 时间推断规则 / 建议关注缓冲天数）
 */
function getBoardSettings() {
  const defaults = {
    nodeTemplates: { tender: TENDER_NODE_DEFS.map((n) => ({ key: n.key, label: n.label, owner: '' })), cost: [], consult: [] },
    timeRules: [],
    watchBufferDays: 0
  };
  try {
    const db = dao.getDb();
    const rows = db.prepare('SELECT key, value FROM board_settings').all();
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const parse = (v, fb) => { try { return v ? JSON.parse(v) : fb; } catch { return fb; } };
    const nodeTemplates = parse(map['board.node_templates'], defaults.nodeTemplates);
    return {
      nodeTemplates: {
        tender: Array.isArray(nodeTemplates?.tender) && nodeTemplates.tender.length ? nodeTemplates.tender : defaults.nodeTemplates.tender,
        cost: Array.isArray(nodeTemplates?.cost) ? nodeTemplates.cost : [],
        consult: Array.isArray(nodeTemplates?.consult) ? nodeTemplates.consult : []
      },
      timeRules: parse(map['board.time_rules'], []),
      watchBufferDays: Number(map['board.watch_buffer_days']) || 0
    };
  } catch (e) {
    return defaults;
  }
}

/**
 * 计算项目节点进度
 * @returns {{ templateAvailable: boolean, nodes: Array, doneCount: number, total: number, currentLabel: string, watchNodeLabel: string }}
 */
function computeNodes(project, files, flows, catMap, settings = null) {
  const categoryCode = project.category_code || project.categoryCode || 'tender';
  const cfg = settings || getBoardSettings();
  const template = (cfg.nodeTemplates && cfg.nodeTemplates[categoryCode]) || [];
  if (categoryCode !== 'tender' || !Array.isArray(template) || template.length === 0) {
    return {
      templateAvailable: false,
      nodes: [],
      doneCount: 0,
      total: 0,
      currentLabel: '节点待定',
      watchNodeLabel: ''
    };
  }

  const readyFiles = (files || []).filter(isReadyFile);
  const byType = (type) => readyFiles.filter((f) => (f.doc_type || f.docType) === type);

  const buildDocDate = (type, dateField, { allowFileFallback = true } = {}) => {
    const list = byType(type);
    if (list.length === 0) return { done: false, date: '', sources: [] };
    const extractedDates = [];
    const sources = [];
    for (const f of list) {
      const ext = parseExtracted(f);
      const d = normalizeDate(ext[dateField]);
      if (d) extractedDates.push(d);
      sources.push({
        fileId: f.id,
        name: f.file_name || f.filename || '',
        extractedDate: d || '',
        uploadedAt: fileDate(f)
      });
    }
    let date = earliestDate(extractedDates);
    if (!date && allowFileFallback) {
      date = earliestDate(list.map(fileDate));
    }
    return { done: !!date, date, sources };
  };

  const now = project.created_at || project.createdAt || '';
  const applyNoDate = normalizeDate(now) || String(now).slice(0, 10);

  const noticeFiles = byType('tender_notice');
  const noticeTriggered = noticeFiles.length > 0;
  const announceInfo = buildDocDate('tender_notice', 'announceDate', { allowFileFallback: true });
  // 前期工作：采购公告上传完成即视为完成（与发公告同一触发，日期优先取公告日期）
  const prepDone = noticeTriggered;
  const prepDate = prepDone ? (announceInfo.date || earliestDate(noticeFiles.map(fileDate))) : '';
  const bidOpenInfo = buildDocDate('tender_notice', 'bidOpeningDate', { allowFileFallback: false });
  const publicInfo = buildDocDate('win_public', 'publicDate', { allowFileFallback: true });
  const winNoticeInfo = buildDocDate('win_notice', 'winNoticeDate', { allowFileFallback: true });

  // 回款：首笔到账流水（不含保证金单列、不含冲正条目）
  const receiptFlow = (flows || [])
    .filter((f) => f.flowType === 'receipt' && !f.isReversal)
    .filter((f) => {
      const cat = catMap && catMap[f.categoryKey];
      return !cat || cat.summaryScope !== 'single';
    })
    .map((f) => f.occurDate)
    .filter(Boolean)
    .sort()[0] || '';

  const rawByKey = {
    apply_no: { done: true, date: applyNoDate, sources: [] },
    preparation: {
      done: prepDone, date: prepDate,
      sources: prepDone ? noticeFiles.map((f) => ({ fileId: f.id, name: f.file_name || '', uploadedAt: fileDate(f) })) : []
    },
    announce: { done: announceInfo.done, date: announceInfo.date, sources: announceInfo.sources },
    bid_open: { done: bidOpenInfo.done, date: bidOpenInfo.date, sources: bidOpenInfo.sources },
    candidate_public: { done: publicInfo.done, date: publicInfo.date, sources: publicInfo.sources },
    win_notice: { done: winNoticeInfo.done, date: winNoticeInfo.date, sources: winNoticeInfo.sources },
    payment: { done: !!receiptFlow, date: receiptFlow, sources: [] }
  };
  const rawNodes = template
    .filter((t) => t && t.key && rawByKey[t.key])
    .map((t) => ({
      key: t.key,
      label: t.label || t.key,
      owner: t.owner || '',
      ...rawByKey[t.key]
    }));

  // 状态标注：done / waiting（中标通知书完成后等待回款）/ current（当前卡点）/ todo
  let prevAllDone = true;
  let currentLabel = '';
  const nodes = rawNodes.map((n) => {
    let state;
    if (n.done) {
      state = 'done';
    } else if (prevAllDone) {
      if (n.key === 'payment' && winNoticeInfo.done) {
        state = 'waiting';
        if (!currentLabel) currentLabel = '等待回款';
      } else {
        state = 'current';
        if (!currentLabel) currentLabel = n.label;
      }
      prevAllDone = false;
    } else {
      state = 'todo';
    }
    return { ...n, state };
  });

  // 时间推断规则 → 预期日期 + 建议关注（超过预期日期 + 缓冲天数仍未完成）
  const rules = (cfg.timeRules || []).filter((r) => r && r.enabled !== false && r.from && r.to);
  const today = todayDateStr();
  const bufferDays = Number(cfg.watchBufferDays) || 0;
  let watchNodeLabel = '';
  for (const n of nodes) {
    if (n.done) continue;
    const candidates = [];
    for (const rule of rules) {
      if (rule.to !== n.key) continue;
      const fromNode = nodes.find((x) => x.key === rule.from);
      if (fromNode && fromNode.done && fromNode.date) {
        const expected = addDays(fromNode.date, Number(rule.days) || 0);
        if (expected) candidates.push(expected);
      }
    }
    if (candidates.length > 0) {
      candidates.sort();
      n.expectedDate = candidates[0];
      const watchAfter = addDays(n.expectedDate, bufferDays);
      n.watch = !!(watchAfter && today > watchAfter);
      if (n.watch && !watchNodeLabel) watchNodeLabel = n.label;
    } else {
      n.expectedDate = '';
      n.watch = false;
    }
  }

  const doneCount = nodes.filter((n) => n.done).length;
  if (!currentLabel) currentLabel = doneCount === nodes.length ? '已完成' : '';
  return {
    templateAvailable: true,
    nodes,
    doneCount,
    total: nodes.length,
    currentLabel,
    watchNodeLabel
  };
}

/**
 * 归档完整度：按项目实际归档模板目录统计「有文件目录 / 模板目录总数」
 */
function computeCompleteness(project, files, formData) {
  try {
    const code = archiveTemplates.resolveTemplateCode({
      category_code: project.category_code,
      category_id: project.category_id,
      archive_template: project.archive_template
    }, formData || {});
    const template = archiveTemplates.getTemplate(code);
    if (!template) return null;
    const items = (template.items || []).filter((it) => !it.fallback);
    const satisfied = new Set();
    (files || []).filter(isReadyFile).forEach((f) => {
      const item = archiveTemplates.resolveFolderItem(template, {
        doc_type: f.doc_type || f.docType,
        folder_key: f.folder_key || f.folderKey
      });
      if (item) satisfied.add(item.key);
    });
    const missing = items.filter((it) => !satisfied.has(it.key)).map((it) => it.name);
    return {
      have: items.length - missing.length,
      total: items.length,
      missing: missing.slice(0, 12)
    };
  } catch (e) {
    return null;
  }
}

function formValue(formData, key) {
  if (!formData) return '';
  const cell = formData[key];
  if (cell && typeof cell === 'object' && 'value' in cell) return cell.value == null ? '' : cell.value;
  return cell == null ? '' : cell;
}

/**
 * 从回款条款文本中提取比例/金额指标
 */
function parsePaymentSegmentMetrics(segment) {
  const seg = String(segment || '');
  let ratio = null;
  const ratioRe = /(\d+(?:\.\d+)?)\s*[%％]/g;
  let m;
  while ((m = ratioRe.exec(seg))) {
    const before = seg.slice(Math.max(0, m.index - 6), m.index);
    if (/下浮|上浮|费率|税率|折扣/.test(before)) continue;
    ratio = Number(m[1]);
    break;
  }
  let amount = null;
  const amountRe = /(?:(?:人民币|RMB|¥|￥)\s*)?(\d[\d,]*(?:\.\d+)?)\s*(万元|万|元)/g;
  while ((m = amountRe.exec(seg))) {
    const before = seg.slice(Math.max(0, m.index - 12), m.index);
    if (/(?:合同金额|合同价款|合同总价|总金额|项目总投资|总投资|中标金额)\s*(?:为|是|：|:)?\s*(?:人民币|¥|￥)?\s*$/.test(before)) {
      continue;
    }
    let n = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(n)) continue;
    if (m[2] === '元') n /= 10000;
    amount = Number(n.toFixed(4));
    break;
  }
  return { ratio, amount };
}

function hasPaymentVerb(text) {
  return /支付|付款|付清|付至|付给|结清|拨付|一次性付|款项/.test(String(text || ''));
}

/**
 * 分析回款条款文本，生成回款分期
 * - 按换行/分号/句号及 1. 2. 第1期 等编号切分
 * - 同一句内出现多个比例/金额/付款动作时再按逗号细分
 * - 没有分期信息时返回一整期（note 为条款原文）
 */
function parsePaymentTermsText(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];

  let normalized = raw.replace(/\r/g, '\n');
  // 列表编号或「第X期」前插入换行
  normalized = normalized.replace(
    /(^|[\s；;。])\s*(?:[（(]\d+[）)]|\d+[、.．)）](?!\d)|第[一二三四五六七八九十百\d]+[期笔次]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/g,
    '$1\n'
  );
  normalized = normalized.replace(/[；;。]/g, '\n');

  const baseParts = normalized.split('\n')
    .map((s) => s.replace(/^[\s,，:：、]+|[\s,，；;。]+$/g, '').trim())
    .filter(Boolean);

  const chunks = [];
  for (const part of baseParts) {
    const percentCount = (part.match(/[%％]/g) || []).length;
    const verbCount = (part.match(/支付|付款|付清|付至|付给|结清|拨付/g) || []).length;
    const amountCount = (part.match(/(?:(?:人民币|RMB|¥|￥)\s*)?\d[\d,]*(?:\.\d+)?\s*(?:万元|万|元)/g) || []).length;
    if (percentCount >= 2 || verbCount >= 2 || amountCount >= 2) {
      const commaParts = part.split(/[，,]/).map((s) => s.trim()).filter(Boolean);
      if (commaParts.length > 1) {
        chunks.push(...commaParts);
      } else {
        const splitMarked = part.replace(
          /([%％]|万元|万|元)\s*(?=(?:剩余|余款|尾款|其余|余下|验收|提交|完成|签订|批复|审计|结算|质保|收到|中标))/g,
          '$1\n'
        );
        const conditionParts = splitMarked
          .split(/\n|(?=(?:剩余|余款|尾款|其余|余下))/)
          .map((s) => s.trim())
          .filter(Boolean);
        chunks.push(...(conditionParts.length > 1 ? conditionParts : [part]));
      }
    } else {
      chunks.push(part);
    }
  }

  const batches = [];
  let pending = '';
  for (const chunk of chunks) {
    const note = chunk.replace(/^[\s,，:：、]+|[\s,，；;。]+$/g, '').trim();
    if (!note) continue;
    const metrics = parsePaymentSegmentMetrics(note);
    const isAlias = /^(?:即|折合?|相当于|约合?|合?计|总计|共计|小写)/.test(note);
    if (isAlias && batches.length > 0) {
      const last = batches[batches.length - 1];
      if (metrics.amount != null && last.amount == null) last.amount = metrics.amount;
      if (metrics.ratio != null && last.ratio == null) last.ratio = metrics.ratio;
      last.note = [last.note, note].filter(Boolean).join('，');
      continue;
    }
    const hasMetric = metrics.ratio != null || metrics.amount != null;
    if (!hasMetric && !hasPaymentVerb(note)) {
      pending = pending ? `${pending}，${note}` : note;
      continue;
    }
    const finalNote = pending ? `${pending}，${note}` : note;
    pending = '';
    const merged = parsePaymentSegmentMetrics(finalNote);
    batches.push({
      index: batches.length + 1,
      ratio: merged.ratio,
      amount: merged.amount,
      note: finalNote
    });
  }
  if (pending) {
    if (batches.length === 0) {
      batches.push({ index: 1, ratio: null, amount: null, note: pending });
    } else {
      const last = batches[batches.length - 1];
      last.note = last.note ? `${last.note}，${pending}` : pending;
    }
  }
  if (batches.length === 0) {
    batches.push({ index: 1, ratio: null, amount: null, note: raw });
  }
  return batches;
}

/**
 * 读取项目侧回款条款（项目归档合同提取字段）
 * - 新数据：单字段 paymentTerms 文本，解析生成回款分期；无分期信息则一期展示
 * - 历史数据：兼容旧版 paymentRatio1/2/3 等字段
 */
function readPaymentTerms(formData) {
  if (!formData) return null;
  const feePayer = String(formValue(formData, 'feePayer') || '').trim();
  const feeRate = String(formValue(formData, 'feeRate') || '').trim();
  const isEstimated = ['是', '1', 'true', true, 1].includes(formValue(formData, 'isEstimated'));
  const rawText = String(formValue(formData, 'paymentTerms') || '').trim();

  let batches = [];
  if (rawText) {
    batches = parsePaymentTermsText(rawText);
  } else {
    // 历史数据：旧版固定 1-3 期字段
    for (let i = 1; i <= 3; i += 1) {
      const ratioRaw = formValue(formData, `paymentRatio${i}`);
      const amountRaw = formValue(formData, `paymentAmount${i}`);
      const note = String(formValue(formData, `paymentNote${i}`) || '').trim();
      const ratio = ratioRaw === '' || ratioRaw == null ? null : Number(ratioRaw);
      const amount = amountRaw === '' || amountRaw == null ? null : Number(amountRaw);
      if ((ratio !== null && Number.isFinite(ratio)) || (amount !== null && Number.isFinite(amount))) {
        const safeRatio = ratio !== null && Number.isFinite(ratio) ? ratio : null;
        const safeAmount = amount !== null && Number.isFinite(amount) ? amount : null;
        batches.push({ index: batches.length + 1, ratio: safeRatio, amount: safeAmount, note });
      }
    }
  }

  // 有合同金额且条款只给比例时，换算每期金额
  const contractAmountRaw = formValue(formData, 'contractAmount');
  const contractAmount = contractAmountRaw === '' || contractAmountRaw == null ? null : Number(contractAmountRaw);
  if (contractAmount !== null && Number.isFinite(contractAmount) && contractAmount > 0) {
    batches.forEach((b) => {
      if (b.amount == null && b.ratio != null) {
        b.amount = Number((contractAmount * b.ratio / 100).toFixed(4));
      }
    });
    if (batches.length === 1 && batches[0].amount == null && batches[0].ratio == null) {
      batches[0].amount = Number(contractAmount.toFixed(4));
    }
  }

  const hasAny = batches.length > 0;
  if (!feePayer && !feeRate && !hasAny && !rawText) return null;
  let totalWan = 0;
  let hasAmount = false;
  batches.forEach((b) => {
    if (b.amount != null && Number.isFinite(b.amount)) {
      totalWan += b.amount;
      hasAmount = true;
    }
  });
  const totalWanValue = hasAmount ? Number(totalWan.toFixed(4)) : null;
  return {
    feePayer,
    feeRate,
    isEstimated,
    rawText,
    batches,
    totalWan: totalWanValue,
    totalCents: totalWanValue != null ? financeService.toCents(totalWanValue) : null
  };
}

function getDepartmentMaps() {
  const departments = userMgmtDao.getDepartments();
  return {
    list: departments,
    map: Object.fromEntries(departments.map((d) => [d.id, d.name]))
  };
}

function buildBaseItem(project, { files, flows, catMap, deptMap, mergedData, settings, overrides }) {
  const nodeInfo = computeNodes(project, files, flows, catMap, settings);
  const rawFormData = mergedData && mergedData.form_data ? mergedData.form_data : null;
  const hasOverrides = overrides && typeof overrides === 'object' && Object.keys(overrides).length > 0;
  const formData = hasOverrides ? { ...(rawFormData || {}), ...overrides } : rawFormData;
  const completeness = computeCompleteness(project, files, formData);
  const paymentTerms = readPaymentTerms(formData);
  const summary = financeService.summarizeFlows(flows || []);

  let derivedDeptId = '';
  try { derivedDeptId = departmentRules.resolveProjectDepartmentId(project) || ''; } catch { derivedDeptId = ''; }
  const departmentName = derivedDeptId ? (deptMap[derivedDeptId] || '—') : '—';
  const categoryCode = project.category_code || 'tender';
  const companyCode = categoryCode === 'cost' ? departmentRules.COMPANY_CODES.ZJGC : departmentRules.COMPANY_CODES.ZJJS;
  const companyLabel = departmentRules.COMPANY_LABELS[companyCode] || '';

  const receivableCents = paymentTerms && paymentTerms.totalCents != null ? paymentTerms.totalCents : null;
  const unreceivedCents = receivableCents != null ? Math.max(0, receivableCents - summary.income.receiptCents) : null;

  let statusText = '进行中';
  if (!nodeInfo.templateAvailable) statusText = '节点待定';
  else if (nodeInfo.doneCount >= nodeInfo.total) statusText = '已完成';
  else if (nodeInfo.watchNodeLabel) statusText = '建议关注';
  const isWatching = nodeInfo.templateAvailable && !!nodeInfo.watchNodeLabel;

  return {
    id: project.id,
    projectNo: project.project_no || '',
    name: project.name || '',
    shortName: project.short_name || '',
    categoryCode,
    categoryName: project.category_name || categoryCode,
    isLegacy: Number(project.is_legacy || 0) === 1,
    region: project.region || '',
    departmentId: derivedDeptId,
    departmentName,
    companyCode,
    companyLabel,
    archiveStatus: project.status || 'draft',
    createdAt: project.created_at || '',
    nodes: nodeInfo.nodes,
    templateAvailable: nodeInfo.templateAvailable,
    progressDone: nodeInfo.doneCount,
    progressTotal: nodeInfo.total,
    currentNodeLabel: nodeInfo.currentLabel,
    watchNodeLabel: nodeInfo.watchNodeLabel || '',
    isWatching,
    completeness,
    paymentTerms,
    finance: {
      invoiceCents: summary.income.invoiceCents,
      receiptCents: summary.income.receiptCents,
      costCents: summary.cost.costCents,
      depositPendingCents: summary.deposit.pendingCents,
      receivableCents,
      unreceivedCents,
      flowCount: summary.flowCount,
      lastOccurDate: summary.lastOccurDate
    },
    statusText
  };
}

function currentMonthPrefix() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * 看板总览（只读投影）
 * @param {Object} params
 * @param {{ isPrivileged: boolean, userId: string, departmentId: string }} scope
 * @param {Object} filters
 */
function listBoard(scope, filters = {}) {
  const db = dao.getDb();
  const { items: projectRows } = dao.getProjects({
    page: 1,
    pageSize: 5000,
    search: filters.search || '',
    isPrivileged: scope.isPrivileged,
    userId: scope.userId,
    departmentId: scope.departmentId,
    categoryCodes: filters.category ? [filters.category] : [],
    regions: filters.region ? [filters.region] : []
  });

  const catMap = Object.fromEntries(financeService.getCategories().map((c) => [c.key, c]));
  const { map: deptMap } = getDepartmentMaps();
  const settings = getBoardSettings();
  const overridesMap = projectMasterDao.getAllOverrides(db);

  // 一次读出全部流水按项目分组
  const allFlows = db.prepare('SELECT * FROM finance_flows ORDER BY occur_date DESC, created_at DESC').all();
  const flowsByProject = {};
  for (const row of allFlows) {
    const mapped = {
      id: row.id,
      projectId: row.project_id,
      flowType: row.flow_type,
      categoryKey: row.category_key,
      amountCents: Number(row.amount_cents) || 0,
      occurDate: row.occur_date,
      remark: row.remark || '',
      reversalOf: row.reversal_of || '',
      reversedBy: row.reversed_by || '',
      isReversal: !!row.reversal_of,
      createdByName: row.created_by_name || '',
      createdAt: row.created_at
    };
    if (!flowsByProject[row.project_id]) flowsByProject[row.project_id] = [];
    flowsByProject[row.project_id].push(mapped);
  }

  const monthPrefix = currentMonthPrefix();
  const catCounts = { all: 0, tender: 0, cost: 0, consult: 0 };
  const stats = {
    inProgress: 0,
    watchCount: 0,
    receivableOutstandingCents: 0,
    monthFlowCount: 0,
    monthReceiptCents: 0,
    monthInvoiceCents: 0,
    monthCostCents: 0
  };

  let items = [];
  for (const p of projectRows) {
    const files = dao.getFilesByProject(p.id);
    const flows = flowsByProject[p.id] || [];
    const mergedData = dao.getMergedData(p.id) || null;
    const item = buildBaseItem(p, { files, flows, catMap, deptMap, mergedData, settings, overrides: overridesMap[p.id] || {} });
    if (filters.departmentId && item.departmentId !== filters.departmentId) continue;
    if (filters.company && item.companyCode !== filters.company) continue;
    items.push(item);

    catCounts.all += 1;
    if (catCounts[item.categoryCode] !== undefined) catCounts[item.categoryCode] += 1;
    if (p.status !== 'archived') stats.inProgress += 1;
    if (item.isWatching) stats.watchCount += 1;
    if (item.finance.unreceivedCents != null) stats.receivableOutstandingCents += item.finance.unreceivedCents;
    for (const f of flows) {
      if (String(f.occurDate || '').startsWith(monthPrefix)) {
        stats.monthFlowCount += 1;
        const cat = catMap[f.categoryKey];
        const scopeType = cat ? cat.summaryScope : 'income';
        if (theFlowIsIncome(f, cat)) {
          if (f.flowType === 'receipt') stats.monthReceiptCents += f.amountCents;
          if (f.flowType === 'invoice') stats.monthInvoiceCents += f.amountCents;
        } else if (theFlowIsCost(f, cat)) {
          stats.monthCostCents += f.amountCents;
        }
      }
    }
  }

  // 排序：进行中优先，历史项目沉底，其余按创建时间倒序
  items.sort((a, b) => {
    if (a.isLegacy !== b.isLegacy) return a.isLegacy ? 1 : -1;
    const aDone = a.statusText === '已完成';
    const bDone = b.statusText === '已完成';
    if (aDone !== bDone) return aDone ? 1 : -1;
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });

  return { items, total: items.length, stats, categoryCounts: catCounts };
}

function theFlowIsIncome(flow, cat) {
  if (!cat) return flow.flowType !== 'cost';
  if (cat.summaryScope === 'income') return flow.flowType === 'invoice' || flow.flowType === 'receipt';
  if (cat.summaryScope === 'auto') return flow.flowType === 'invoice' || flow.flowType === 'receipt';
  return false;
}

function theFlowIsCost(flow, cat) {
  if (!cat) return flow.flowType === 'cost';
  if (cat.summaryScope === 'cost') return flow.flowType === 'cost';
  if (cat.summaryScope === 'auto') return flow.flowType === 'cost';
  return false;
}

/**
 * 看板详情（只读）
 */
function getBoardDetail(projectId, scope) {
  const project = dao.getProjectWithDepartment(projectId);
  if (!project) return { notFound: true };
  const hasAccess = scope.isPrivileged
    || dao.canAccessProject(project, scope.userId);
  if (!hasAccess) return { forbidden: true };

  const files = dao.getFilesByProject(projectId);
  const catMap = Object.fromEntries(financeService.getCategories().map((c) => [c.key, c]));
  const { map: deptMap } = getDepartmentMaps();
  const mergedData = dao.getMergedData(projectId) || null;
  const overrides = projectMasterDao.getOverrides(projectId);
  const finance = financeService.getProjectFinance(projectId);
  const flows = finance.flows;
  const item = buildBaseItem(project, { files, flows, catMap, deptMap, mergedData, settings: getBoardSettings(), overrides });

  const formData = mergedData && mergedData.form_data ? mergedData.form_data : {};
  const segmentInfo = projectMasterSegments.buildMasterSegments(project, {
    mergedData,
    files,
    formData,
    globalOverrides: overrides
  });
  const master = buildMasterFields(item, formData, overrides, segmentInfo);
  const masterSnapshots = projectMasterDao.listSnapshots(projectId, { withMaster: true });
  for (const snapshot of masterSnapshots) {
    if (snapshot && snapshot.master) {
      snapshot.master.segments = Array.isArray(snapshot.master.segments) ? snapshot.master.segments : [];
    }
  }

  return {
    project: item,
    master,
    masterSnapshots,
    canEditMaster: !!scope.canEditMaster,
    masterEditableFields: projectMasterDao.EDITABLE_FIELDS,
    nodes: item.nodes,
    completeness: item.completeness,
    paymentTerms: item.paymentTerms,
    finance: {
      summary: finance.summary,
      flows
    }
  };
}

function saveBoardSettings(input = {}) {
  const db = dao.getDb();
  const upsert = db.prepare(`
    INSERT INTO board_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);
  const current = getBoardSettings();
  if (input.nodeTemplates && typeof input.nodeTemplates === 'object') {
    const clean = { tender: [], cost: [], consult: [] };
    for (const code of Object.keys(clean)) {
      const list = Array.isArray(input.nodeTemplates[code]) ? input.nodeTemplates[code] : [];
      clean[code] = list
        .filter((n) => n && n.key)
        .map((n) => ({
          key: String(n.key),
          label: String(n.label || n.key).trim().slice(0, 40),
          owner: String(n.owner || '').trim().slice(0, 60)
        }));
    }
    upsert.run('board.node_templates', JSON.stringify(clean));
  }
  if (Array.isArray(input.timeRules)) {
    const cleanRules = input.timeRules
      .filter((r) => r && r.from && r.to && r.from !== r.to)
      .map((r, i) => ({
        id: String(r.id || `rule_${r.from}_${r.to}_${i}`),
        from: String(r.from),
        to: String(r.to),
        days: Math.max(0, Number(r.days) || 0),
        enabled: r.enabled !== false
      }));
    upsert.run('board.time_rules', JSON.stringify(cleanRules));
  }
  if (input.watchBufferDays !== undefined && input.watchBufferDays !== null && input.watchBufferDays !== '') {
    const d = Math.max(0, Number(input.watchBufferDays) || 0);
    upsert.run('board.watch_buffer_days', String(d));
  }
  return getBoardSettings();
}

module.exports = {
  TENDER_NODE_DEFS,
  computeNodes,
  computeCompleteness,
  readPaymentTerms,
  getBoardSettings,
  saveBoardSettings,
  listBoard,
  getBoardDetail
};
