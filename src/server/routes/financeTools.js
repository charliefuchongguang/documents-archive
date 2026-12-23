/**
 * 财务工具箱（出纳工具）接口
 * 移植自离线版「财务工具箱」：对账单中心 / 回款关联 / 银行回单核对 / 保证金查询
 * 全部接口需登录 + 财务角色（admin/finance）；历史记录所有财务共享可见
 */
const express = require('express');
const multer = require('multer');
const path = require('path');
const AdmZip = require('adm-zip');
const router = express.Router();

const { requireFinance } = require('../middleware/auth');
const cfg = require('../services/financeTools/config');
const { toIso, fromIso, parseDate } = require('../services/financeTools/shared/text');
const stmtRepo = require('../services/financeTools/statementCenter/repository');
const stmtImporter = require('../services/financeTools/statementCenter/importer');
const adapters = require('../services/financeTools/statementCenter/adapters');
const filterEngine = require('../services/financeTools/depositQuery/filterEngine');
const sheetWriter = require('../services/financeTools/depositQuery/sheetWriter');
const paramExtractor = require('../services/financeTools/depositQuery/paramExtractor');
const paymentReader = require('../services/financeTools/paymentMatch/excelReader');
const matcher = require('../services/financeTools/paymentMatch/matcher');
const paymentWriter = require('../services/financeTools/paymentMatch/excelWriter');
const reconcileCore = require('../services/financeTools/bankReconcile/reconcile');
const taskStore = require('../services/financeTools/taskStore');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 30 }
});

router.use(requireFinance);

/* ==================== 通用工具 ==================== */

function ah(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** 修正 multer/busboy 的 latin1 文件名乱码 */
function decodeName(name) {
  const raw = String(name || 'file');
  if (/[\u0080-\u00ff]/.test(raw) && !/[\u4e00-\u9fff]/.test(raw)) {
    try {
      const converted = Buffer.from(raw, 'latin1').toString('utf8');
      if (!converted.includes('\ufffd')) return converted;
    } catch { /* keep raw */ }
  }
  return raw;
}

function currentUser(req) {
  const u = req.financeUser || {};
  return { id: u.id || req.user?.userid || '', name: u.name || req.user?.name || '', username: u.username || '' };
}

function attachmentHeader(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function dateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** 解析 YYYY-MM-DD 或带时间文本为 Date，纯日期按 startOfDay / endOfDay 语义 */
function parseRangeBoundary(raw, isEnd) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const dt = parseDate(text);
  if (!dt) throw httpError(400, `无法解析时间：${raw}`);
  const hasTime = /\d{1,2}\s*[:：]\s*\d{1,2}/.test(text);
  if (!hasTime) {
    return isEnd
      ? new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 23, 59, 59)
      : new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, 0, 0);
  }
  return dt;
}

function requireTask(type, id) {
  const task = taskStore.getTask(id, type);
  if (!task) throw httpError(404, '任务不存在或已删除');
  return task;
}

/* ==================== 当前用户 ==================== */

router.get('/me', (req, res) => {
  const u = req.financeUser || {};
  const code = u.roleCode || u.role || '';
  res.json({
    user: {
      id: u.id || '',
      name: u.name || '',
      username: u.username || '',
      roleCode: code,
      isAdmin: code === 'admin'
    }
  });
});

/* ==================== 对账单管理中心 ==================== */

router.post('/statements/import', upload.array('files', 20), ah(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, '请选择要导入的对账单文件');
  const reports = [];
  for (const f of files) {
    const filename = decodeName(f.originalname);
    try {
      const report = await stmtImporter.importStatementBuffer({ buffer: f.buffer, filename });
      reports.push(report);
    } catch (e) {
      reports.push({ sourceFile: filename, sourceName: filename, status: 'failed', error: e.message });
    }
  }
  res.json({ reports });
}));

router.post('/statements/dry-run', upload.array('files', 20), ah(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw httpError(400, '请选择要试运行的对账单文件');
  const reports = [];
  for (const f of files) {
    const filename = decodeName(f.originalname);
    try {
      reports.push(await stmtImporter.dryRunStatementBuffer({ buffer: f.buffer, filename }));
    } catch (e) {
      reports.push({ sourceFile: filename, sourceName: filename, status: 'failed', error: e.message });
    }
  }
  res.json({ reports });
}));

router.get('/statements/statistics', ah(async (req, res) => {
  res.json({ statistics: stmtRepo.getStatistics() });
}));

router.get('/statements/batches', ah(async (req, res) => {
  res.json({ batches: stmtRepo.listBatches(200) });
}));

router.delete('/statements/batches/:id', ah(async (req, res) => {
  const deleted = stmtRepo.deleteBatch(Number(req.params.id));
  res.json({ deleted });
}));

router.delete('/statements/months/:monthKey', ah(async (req, res) => {
  const deleted = stmtRepo.deleteMonth(req.params.monthKey);
  res.json({ deleted });
}));

router.get('/statements', ah(async (req, res) => {
  const q = req.query || {};
  const page = Number(q.page) || 1;
  const pageSize = Number(q.pageSize) || 50;
  let start = q.start ? parseRangeBoundary(q.start, false) : null;
  let end = q.end ? parseRangeBoundary(q.end, true) : null;
  const result = stmtRepo.listRecords({
    monthKey: q.monthKey || '',
    keyword: q.keyword || '',
    debitCredit: q.debitCredit || '',
    batchId: q.batchId || '',
    start: start ? toIso(start) : '',
    end: end ? toIso(end) : '',
    page,
    pageSize
  });
  res.json({
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    records: result.records.map(stmtRepo.serializeRecord)
  });
}));

/* ==================== 保证金查询 ==================== */

function validateDepositParams(body) {
  const projectName = String(body.projectName || '').trim();
  if (!projectName) throw httpError(400, '请填写项目名称');
  const amountNum = Number(body.depositAmount);
  if (body.depositAmount === '' || body.depositAmount === null || body.depositAmount === undefined
    || !Number.isFinite(amountNum) || amountNum <= 0) {
    throw httpError(400, '请填写有效的保证金金额（大于 0 的数字）');
  }
  const manager = String(body.manager || '').trim();
  if (!manager) throw httpError(400, '请填写项目负责人');
  let startTime;
  let endTime;
  try {
    startTime = filterEngine.resolveStartTime(body.startText);
  } catch (e) {
    throw httpError(400, e.message);
  }
  try {
    endTime = filterEngine.resolveEndTime(body.endText);
  } catch (e) {
    throw httpError(400, e.message);
  }
  if (startTime > endTime) throw httpError(400, '缴纳起始时间不能晚于截止时间');
  const bidders = [];
  const seen = new Set();
  for (const raw of (Array.isArray(body.bidders) ? body.bidders : [])) {
    const b = String(raw || '').trim();
    if (b && !seen.has(b)) { seen.add(b); bidders.push(b); }
  }
  if (!bidders.length) throw httpError(400, '至少填写一家投标单位');
  const tenderer = String(body.tenderer || '').trim() || cfg.DEPOSIT_TENDERER;
  return {
    params: {
      projectName,
      depositAmount: amountNum,
      manager,
      startTime: toIso(startTime),
      endTime: toIso(endTime),
      bidders,
      tenderer
    },
    paramsInput: {
      startText: String(body.startText || '').trim(),
      endText: String(body.endText || '').trim()
    }
  };
}

router.post('/deposit/tasks', ah(async (req, res) => {
  const { params, paramsInput } = validateDepositParams(req.body || {});
  const startTime = fromIso(params.startTime);
  const endTime = fromIso(params.endTime);
  const records = stmtRepo.queryRecords(startTime, endTime);
  const report = filterEngine.filterAndAssign(records, {
    startTime,
    endTime,
    depositAmount: params.depositAmount,
    bidders: params.bidders
  });
  const data = {
    params,
    paramsInput,
    rows: report.rows,
    warnings: report.warnings,
    stats: {
      hitCount: report.hitCount,
      matchedCount: report.matchedCount,
      pendingCount: report.pendingCount,
      unpaidCount: report.unpaidCount
    },
    lastExportedAt: null
  };
  const task = taskStore.createTask('deposit', params.projectName, data, currentUser(req));
  res.json({ task });
}));

router.get('/deposit/tasks', ah(async (req, res) => {
  res.json({ tasks: taskStore.listTasks('deposit') });
}));

router.get('/deposit/tasks/:id', ah(async (req, res) => {
  res.json({ task: requireTask('deposit', req.params.id) });
}));

router.post('/deposit/tasks/:id/actions', ah(async (req, res) => {
  const task = requireTask('deposit', req.params.id);
  const { seq, action, bidderName } = req.body || {};
  const bidders = (task.data.params && task.data.params.bidders) || [];
  let rows;
  try {
    rows = filterEngine.applyManualAction(task.data.rows || [], bidders, seq, action, bidderName);
  } catch (e) {
    throw httpError(400, e.message);
  }
  const data = {
    ...task.data,
    rows,
    stats: recomputeDepositStats(rows, task.data.stats)
  };
  const updated = taskStore.updateTask(task.id, data, currentUser(req));
  res.json({ task: updated });
}));

function recomputeDepositStats(rows, oldStats) {
  return {
    hitCount: (oldStats && oldStats.hitCount) || 0,
    matchedCount: rows.filter((r) => r.status === 'matched').length,
    pendingCount: rows.filter((r) => r.status === 'pending').length,
    unpaidCount: rows.filter((r) => r.status === 'unpaid').length
  };
}

router.delete('/deposit/tasks/:id', ah(async (req, res) => {
  requireTask('deposit', req.params.id);
  res.json({ deleted: taskStore.deleteTask(req.params.id, 'deposit') });
}));

router.post('/deposit/tasks/:id/export', ah(async (req, res) => {
  const task = requireTask('deposit', req.params.id);
  const rows = task.data.rows || [];
  const pending = rows.filter((r) => r.status === filterEngine.STATUS_PENDING).length;
  if (pending) {
    throw httpError(400, `还有 ${pending} 条记录待确认，请为其指定归属单位，或选择忽略（与本项目无关）`);
  }
  const buffer = await sheetWriter.generateQuerySheet(task.data);
  const filename = sheetWriter.buildOutputFilename(task.data.params && task.data.params.projectName);
  task.data.lastExportedAt = new Date().toISOString();
  taskStore.updateTask(task.id, task.data, currentUser(req));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', attachmentHeader(filename));
  res.setHeader('X-Export-Filename', encodeURIComponent(filename));
  res.send(buffer);
}));

router.post('/deposit/extract-params', upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw httpError(400, '请选择查询单 Excel 文件');
  const filename = decodeName(req.file.originalname);
  try {
    const params = await paramExtractor.extractDepositParams(req.file.buffer, filename);
    res.json({ params });
  } catch (e) {
    throw httpError(400, e.message);
  }
}));

/* ==================== 回款关联（回款记录匹配部门台账） ==================== */

const MATCH_STATUSES = ['matched', 'pending', 'unmatched'];

function serializeBankRecord(r) {
  return {
    rowIndex: r.rowIndex,
    filePath: r.filePath,
    fileName: r.fileName || path.basename(r.filePath || ''),
    voucherNo: r.voucherNo || '',
    transactionTime: r.transactionTime ? toIso(fromIso(r.transactionTime) || r.transactionTime) : null,
    debitCredit: r.debitCredit || '贷',
    amount: r.amount,
    counterparty: r.counterparty || '',
    abstract: r.abstract || null,
    remarks: r.remarks || null,
    sheetName: r.sheetName || null
  };
}

function serializeLedgerRecord(l) {
  return {
    rowIndex: l.rowIndex,
    filePath: l.filePath,
    fileName: l.fileName || path.basename(l.filePath || ''),
    contractName: l.contractName || null,
    subProjectName: l.subProjectName || null,
    owner: l.owner,
    feeAmount: l.feeAmount === undefined ? null : l.feeAmount,
    feeType: l.feeType || 'fixed',
    expectedDate: l.expectedDate ? toIso(fromIso(l.expectedDate) || l.expectedDate) : null,
    actualDate: l.actualDate || null,
    sheetName: l.sheetName || null
  };
}

function serializeMatchResult(mr) {
  return {
    bankRecord: serializeBankRecord(mr.bankRecord),
    ledgerRecord: mr.ledgerRecord ? serializeLedgerRecord(mr.ledgerRecord) : null,
    confidence: mr.confidence || 0,
    status: mr.status,
    matchReason: mr.matchReason || '',
    isConfirmed: !!mr.isConfirmed,
    isIgnored: !!mr.isIgnored,
    candidates: (mr.candidates || []).map(serializeLedgerRecord)
  };
}

router.post('/payment-match/tasks', upload.fields([
  { name: 'bankFile', maxCount: 1 },
  { name: 'ledgerFiles', maxCount: 20 }
]), ah(async (req, res) => {
  const files = req.files || {};
  const bankFiles = files.bankFile || [];
  const ledgerFiles = files.ledgerFiles || [];
  if (!ledgerFiles.length) throw httpError(400, '请至少上传一份部门台账');
  if (!bankFiles.length && !(req.body.bankStart && req.body.bankEnd)) {
    throw httpError(400, '请上传银行对账单，或选择对账单库时间范围');
  }

  const taskId = taskStore.newId();
  const ledgerRecords = [];
  const storedLedgerFiles = {};
  let ledgerIndex = 0;
  for (const f of ledgerFiles) {
    ledgerIndex += 1;
    const filename = decodeName(f.originalname);
    let rel;
    try {
      rel = taskStore.saveTaskFile(taskId, 'ledger', filename, f.buffer);
      const parsed = await paymentReader.parseLedger(f.buffer, filename, rel);
      for (const rec of parsed) rec.fileName = filename;
      ledgerRecords.push(...parsed);
      storedLedgerFiles[rel] = { name: filename };
    } catch (e) {
      throw httpError(400, `读取台账「${filename}」失败：${e.message}`);
    }
  }

  let bankRecords = [];
  const storedBankFiles = {};
  let bankSource = 'file';
  let bankSourceLabel = '';
  if (bankFiles.length) {
    const f = bankFiles[0];
    const filename = decodeName(f.originalname);
    try {
      const rel = taskStore.saveTaskFile(taskId, 'bank', filename, f.buffer);
      bankRecords = await paymentReader.parseBankStatement(f.buffer, filename, rel);
      for (const rec of bankRecords) rec.fileName = filename;
      storedBankFiles[rel] = { name: filename };
      bankSourceLabel = filename;
    } catch (e) {
      taskStore.deleteTask(taskId);
      throw httpError(400, `读取银行对账单「${filename}」失败：${e.message}`);
    }
  } else {
    bankSource = 'library';
    try {
      const start = parseRangeBoundary(req.body.bankStart, false);
      const end = parseRangeBoundary(req.body.bankEnd, true);
      if (!start || !end) throw httpError(400, '请选择对账单库的起止时间');
      if (start > end) throw httpError(400, '对账单库起始时间不能晚于截止时间');
      const records = stmtRepo.queryRecords(start, end);
      bankRecords = adapters.toBankRecords(records);
      bankSourceLabel = `对账单库 ${req.body.bankStart} ~ ${req.body.bankEnd}`;
    } catch (e) {
      taskStore.deleteTask(taskId);
      if (e.status) throw e;
      throw httpError(400, e.message);
    }
  }

  const rawResults = matcher.matchAllRecords(bankRecords, ledgerRecords);
  const serializedLedgerRecords = ledgerRecords.map(serializeLedgerRecord);
  const data = {
    bankSource,
    bankSourceLabel,
    files: { bank: storedBankFiles, ledger: storedLedgerFiles },
    ledgerRecords: serializedLedgerRecords,
    results: rawResults.map(serializeMatchResult)
  };
  // 复用已生成的 taskId 建任务：createTask 内部生成新 id，这里用直接写入以保持文件路径一致
  const db = stmtRepo.getDb();
  const now = new Date().toISOString();
  const user = currentUser(req);
  db.prepare(`
    INSERT INTO fin_tool_tasks (id, type, title, data, created_by, created_by_name, created_at, updated_by, updated_by_name, updated_at)
    VALUES (?, 'payment_match', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(taskId, `${bankSourceLabel} 回款匹配`, JSON.stringify(data), user.id, user.name, now, user.id, user.name, now);
  const task = taskStore.getTask(taskId);
  res.json({ task });
}));

router.get('/payment-match/tasks', ah(async (req, res) => {
  res.json({ tasks: taskStore.listTasks('payment_match') });
}));

router.get('/payment-match/tasks/:id', ah(async (req, res) => {
  res.json({ task: requireTask('payment_match', req.params.id) });
}));

router.put('/payment-match/tasks/:id/results', ah(async (req, res) => {
  const task = requireTask('payment_match', req.params.id);
  const incoming = Array.isArray(req.body && req.body.results) ? req.body.results : null;
  if (!incoming) throw httpError(400, '结果数据格式错误');
  const oldResults = task.data.results || [];
  if (incoming.length !== oldResults.length) {
    throw httpError(400, '结果数量与任务不一致，请刷新后重试');
  }
  const ledgerPool = task.data.ledgerRecords || [];
  const findLedger = (candidate) => {
    if (!candidate) return null;
    const key = `${candidate.filePath}|${candidate.sheetName}|${candidate.rowIndex}`;
    return ledgerPool.find((l) => `${l.filePath}|${l.sheetName}|${l.rowIndex}` === key) || null;
  };
  const merged = oldResults.map((old, idx) => {
    const inc = incoming[idx] || {};
    const status = MATCH_STATUSES.includes(inc.status) ? inc.status : old.status;
    let ledgerRecord = old.ledgerRecord || null;
    if ('ledgerRecord' in inc) {
      if (inc.ledgerRecord === null) ledgerRecord = null;
      else {
        const matchedLedger = findLedger(inc.ledgerRecord);
        if (!matchedLedger) throw httpError(400, `第 ${idx + 1} 条结果的关联台账不存在`);
        ledgerRecord = matchedLedger;
      }
    }
    if (status !== 'unmatched' && !ledgerRecord) {
      throw httpError(400, `第 ${idx + 1} 条结果缺少关联台账`);
    }
    return {
      ...old,
      ledgerRecord,
      status,
      confidence: typeof inc.confidence === 'number' && Number.isFinite(inc.confidence)
        ? inc.confidence : old.confidence,
      matchReason: typeof inc.matchReason === 'string' ? inc.matchReason : old.matchReason,
      isConfirmed: typeof inc.isConfirmed === 'boolean' ? inc.isConfirmed : old.isConfirmed,
      isIgnored: typeof inc.isIgnored === 'boolean' ? inc.isIgnored : old.isIgnored
    };
  });
  const data = { ...task.data, results: merged };
  const updated = taskStore.updateTask(task.id, data, currentUser(req));
  res.json({ task: updated });
}));

router.delete('/payment-match/tasks/:id', ah(async (req, res) => {
  requireTask('payment_match', req.params.id);
  res.json({ deleted: taskStore.deleteTask(req.params.id, 'payment_match') });
}));

router.get('/payment-match/tasks/:id/report', ah(async (req, res) => {
  const task = requireTask('payment_match', req.params.id);
  const buffer = await paymentWriter.exportReportBuffer(task.data.results || []);
  const filename = `匹配报告_${dateStamp()}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', attachmentHeader(filename));
  res.send(buffer);
}));

router.post('/payment-match/tasks/:id/writeback', ah(async (req, res) => {
  const task = requireTask('payment_match', req.params.id);
  const results = task.data.results || [];
  const summary = paymentWriter.getUpdateSummary(results);
  const markable = results.filter((mr) => mr.isConfirmed && ['matched', 'pending'].includes(mr.status)
    && mr.bankRecord && mr.bankRecord.filePath);
  if (!summary.totalCount && !markable.length) {
    throw httpError(400, '没有可回写的已确认记录（请先勾选确认匹配结果）');
  }

  const ledgerBuffers = new Map();
  for (const l of task.data.ledgerRecords || []) {
    if (!l.filePath || ledgerBuffers.has(l.filePath)) continue;
    const buf = taskStore.readTaskFile(l.filePath);
    if (buf) ledgerBuffers.set(l.filePath, buf);
  }
  const bankBuffers = new Map();
  for (const mr of markable) {
    const fp = mr.bankRecord.filePath;
    if (bankBuffers.has(fp)) continue;
    const buf = taskStore.readTaskFile(fp);
    if (buf) bankBuffers.set(fp, buf);
  }

  const ledgerOut = await paymentWriter.updateLedgerFiles(results, ledgerBuffers);
  const bankOut = await paymentWriter.markBankStatements(results, bankBuffers);
  const zip = new AdmZip();
  for (const f of ledgerOut.updatedFiles) {
    zip.addFile(`台账/${f.fileName}`, f.buffer);
  }
  for (const f of bankOut.markedFiles) {
    zip.addFile(`对账单/${f.fileName}`, f.buffer);
  }
  if (!ledgerOut.updatedFiles.length && !bankOut.markedFiles.length) {
    const msg = [...ledgerOut.errors, ...bankOut.errors].join('；') || '没有生成任何回写文件';
    throw httpError(400, msg);
  }
  const notes = [
    `台账回写：共更新 ${ledgerOut.totalUpdated} 条记录到账时间`,
    ...ledgerOut.updatedFiles.map((f) => `  - 台账/${f.fileName}：${f.count} 条`),
    `银行对账单标记：共标记 ${bankOut.totalMarked} 条记录`,
    ...bankOut.markedFiles.map((f) => `  - 对账单/${f.fileName}：${f.markedCount} 条`),
    ...(ledgerOut.errors.length || bankOut.errors.length
      ? ['', '警告：', ...ledgerOut.errors, ...bankOut.errors] : []),
    '',
    '说明：本压缩包内为回写后的新文件，原上传文件未被修改。'
  ].join('\r\n');
  zip.addFile('回写说明.txt', Buffer.from(notes, 'utf8'));
  const filename = `回款关联回写_${dateStamp()}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', attachmentHeader(filename));
  res.send(zip.toBuffer());
}));

/* ==================== 银行回单核对（银行回单 vs 用友记录） ==================== */

function serializeReconcileBankRow(r) {
  const { transactionTime, ...rest } = r;
  return { ...rest, transactionTime: transactionTime ? toIso(transactionTime) : null };
}

router.post('/reconcile/tasks', upload.fields([
  { name: 'bankFile', maxCount: 1 },
  { name: 'accountingFile', maxCount: 1 }
]), ah(async (req, res) => {
  const files = req.files || {};
  const bankFiles = files.bankFile || [];
  const accFiles = files.accountingFile || [];
  if (!accFiles.length) throw httpError(400, '请上传用友记录文件');
  if (!bankFiles.length && !(req.body.bankStart && req.body.bankEnd)) {
    throw httpError(400, '请上传银行回单文件，或选择对账单库时间范围');
  }
  let minScore = Number(req.body.minScore);
  if (req.body.minScore === undefined || req.body.minScore === '' || !Number.isFinite(minScore)) {
    minScore = cfg.RECONCILE_MIN_SCORE;
  }
  if (minScore < 0 || minScore > 100) throw httpError(400, '匹配分数阈值应在 0 ~ 100 之间');

  const taskId = taskStore.newId();
  const storedFiles = { bank: {}, accounting: {} };
  const user = currentUser(req);
  const now = new Date().toISOString();
  const db = stmtRepo.getDb();

  let bankRows = [];
  let bankSource = 'file';
  let bankSourceLabel = '';
  if (bankFiles.length) {
    const f = bankFiles[0];
    const filename = decodeName(f.originalname);
    let rel;
    try {
      rel = taskStore.saveTaskFile(taskId, 'bank', filename, f.buffer);
      storedFiles.bank[rel] = { name: filename };
      const { records, report } = await stmtImporter.parseStatementBuffer(f.buffer, filename);
      if (report.error) throw new Error(report.error);
      bankRows = adapters.toReconcileBankRows(records);
      bankSourceLabel = filename;
    } catch (e) {
      taskStore.deleteTask(taskId);
      throw httpError(400, `读取银行回单「${filename}」失败：${e.message}`);
    }
  } else {
    bankSource = 'library';
    try {
      const start = parseRangeBoundary(req.body.bankStart, false);
      const end = parseRangeBoundary(req.body.bankEnd, true);
      if (!start || !end) throw httpError(400, '请选择对账单库的起止时间');
      if (start > end) throw httpError(400, '对账单库起始时间不能晚于截止时间');
      const records = stmtRepo.queryRecords(start, end);
      bankRows = adapters.toReconcileBankRows(records);
      bankSourceLabel = `对账单库 ${req.body.bankStart} ~ ${req.body.bankEnd}`;
    } catch (e) {
      taskStore.deleteTask(taskId);
      if (e.status) throw e;
      throw httpError(400, e.message);
    }
  }

  const af = accFiles[0];
  const accName = decodeName(af.originalname);
  let accountingRows;
  try {
    const rel = taskStore.saveTaskFile(taskId, 'accounting', accName, af.buffer);
    storedFiles.accounting[rel] = { name: accName };
    accountingRows = await reconcileCore.parseAccountingBuffer(af.buffer, accName);
  } catch (e) {
    taskStore.deleteTask(taskId);
    throw httpError(400, `读取用友记录「${accName}」失败：${e.message}`);
  }

  const result = reconcileCore.reconcile(bankRows, accountingRows, minScore);
  const data = {
    bankSource,
    bankSourceLabel,
    accountingName: accName,
    minScore,
    bankRows: bankRows.map(serializeReconcileBankRow),
    accountingRows,
    matches: result.matches,
    unmatchedBank: result.unmatchedBank,
    unmatchedAccounting: result.unmatchedAccounting,
    report: result.report,
    stats: result.stats,
    files: storedFiles
  };
  db.prepare(`
    INSERT INTO fin_tool_tasks (id, type, title, data, created_by, created_by_name, created_at, updated_by, updated_by_name, updated_at)
    VALUES (?, 'reconcile', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(taskId, `${bankSourceLabel} 银行回单核对`, JSON.stringify(data), user.id, user.name, now, user.id, user.name, now);
  res.json({ task: taskStore.getTask(taskId) });
}));

router.get('/reconcile/tasks', ah(async (req, res) => {
  res.json({ tasks: taskStore.listTasks('reconcile') });
}));

router.get('/reconcile/tasks/:id', ah(async (req, res) => {
  res.json({ task: requireTask('reconcile', req.params.id) });
}));

router.delete('/reconcile/tasks/:id', ah(async (req, res) => {
  requireTask('reconcile', req.params.id);
  res.json({ deleted: taskStore.deleteTask(req.params.id, 'reconcile') });
}));

router.get('/reconcile/tasks/:id/export', ah(async (req, res) => {
  const task = requireTask('reconcile', req.params.id);
  const buffer = await reconcileCore.buildExportZip(task.data);
  const filename = `银行回单核对_${dateStamp()}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', attachmentHeader(filename));
  res.send(buffer);
}));

module.exports = router;
