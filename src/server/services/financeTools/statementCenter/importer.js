/**
 * 对账单管理中心导入器
 * 移植自离线版 statement_center/core/importer.py
 * 流程：校验 -> 表头定位（前 10 行，跳过 [HISTORYDETAIL] 等标记行）-> 13 列模糊映射
 *      -> 逐行预处理（时间解析失败归 'UNPARSED' 月）-> 去重键 -> 单事务入库 -> 归档源文件
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  UNPARSED_KEY,
  STATEMENT_COLUMNS,
  STATEMENT_REQUIRED_COLS,
  STATEMENT_ARCHIVE_DIR
} = require('../config');
const {
  cleanAmount,
  parseDate,
  toIso,
  fmtDate,
  normalizeForMatch,
  safeStr,
  isBlank
} = require('../shared/text');
const {
  readWorkbook,
  findHeaderRow,
  headerTexts,
  rowValues
} = require('../shared/excel');
const repo = require('./repository');

const SERVER_ROOT = path.join(__dirname, '..', '..', '..');

const STR_FIELDS = [
  'voucher_no', 'debit_credit', 'counterparty_acct', 'counterparty_bank_no',
  'counterparty', 'counterparty_bank_name', 'purpose', 'abstract', 'remarks'
];
const AMOUNT_FIELDS = ['amount_out', 'amount_in'];

/** 将标准列（英文字段 -> 中文表头）模糊映射到实际表头，返回 {英文字段: 实际表头} */
function mapStatementColumns(headers) {
  const mapping = {};
  const normHeaders = headers.map((h) => [h, normalizeForMatch(h)]);
  for (const [field, cn] of Object.entries(STATEMENT_COLUMNS)) {
    if (headers.includes(cn)) {
      mapping[field] = cn;
      continue;
    }
    const normCn = normalizeForMatch(cn);
    for (const [h, nh] of normHeaders) {
      if (nh && (nh.includes(normCn) || normCn.includes(nh))) {
        mapping[field] = h;
        break;
      }
    }
  }
  return mapping;
}

function dedupKeyNormal(tIso, debitCredit, amountOut, amountIn, counterpartyAcct, abstract) {
  const amt = (x) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(2) : '');
  const raw = [
    tIso || '',
    String(debitCredit || '').trim(),
    amt(amountOut),
    amt(amountIn),
    String(counterpartyAcct || '').trim(),
    String(abstract || '').trim()
  ].join('|');
  return crypto.createHash('sha1').update(raw, 'utf8').digest('hex');
}

function dedupKeyUnparsed(rawValues) {
  const raw = 'UNPARSED|' + rawValues.map((v) => (v === null || v === undefined ? '' : String(v))).join('|');
  return crypto.createHash('sha1').update(raw, 'utf8').digest('hex');
}

function buildHeaderIndex(headers) {
  const index = new Map();
  headers.forEach((h, i) => {
    if (h && !index.has(h)) index.set(h, i);
  });
  return index;
}

function parseRowValues(values, colMap, headerIndex) {
  const get = (field) => {
    const h = colMap[field];
    if (h === undefined || h === null) return null;
    const i = headerIndex.get(h);
    if (i === undefined || i >= values.length) return null;
    return values[i];
  };
  const rawValues = Object.keys(STATEMENT_COLUMNS).map((f) => get(f));
  if (rawValues.every((v) => v === null || v === undefined || (typeof v === 'string' && !v.trim()))) {
    return { isEmpty: true };
  }
  const fields = {};
  for (const f of STR_FIELDS) fields[f] = safeStr(get(f));
  for (const f of AMOUNT_FIELDS) fields[f] = cleanAmount(get(f));
  fields.balance_raw = safeStr(get('balance'));
  fields.balance = cleanAmount(get('balance'));
  const t = parseDate(get('transaction_time'));
  fields.transaction_time = t;
  fields.time_parse_failed = t === null;
  return { fields, rawValues, isEmpty: false };
}

/**
 * 解析单个对账单文件（不写库）
 * @returns {{records: Array, report: object}}
 */
async function parseStatementBuffer(buffer, filename) {
  const report = {
    sourceFile: filename,
    sourceName: filename,
    batchId: null,
    totalRows: 0,
    inserted: 0,
    skippedDuplicate: 0,
    timeParseFailed: 0,
    earliestTransactionDate: null,
    perMonth: {},
    warnings: [],
    status: 'failed',
    error: null
  };
  let sheets;
  try {
    sheets = await readWorkbook(buffer, filename);
  } catch (e) {
    report.error = e.message;
    return { records: [], report };
  }

  const records = [];
  try {
    const targetSheets = [];
    for (const sheet of sheets) {
      const hr = findHeaderRow(sheet, STATEMENT_REQUIRED_COLS, 10);
      if (!hr) continue;
      const headers = headerTexts(sheet, hr);
      const colMap = mapStatementColumns(headers);
      const mappedActual = new Set(Object.values(colMap));
      const missing = STATEMENT_REQUIRED_COLS.filter((c) => !mappedActual.has(c));
      if (missing.length) {
        throw new Error(`Sheet [${sheet.name}] 缺少必需列: ${missing.join(', ')}`);
      }
      targetSheets.push({
        sheet,
        hr,
        colMap,
        headerIndex: buildHeaderIndex(headers)
      });
    }
    if (!targetSheets.length) {
      throw new Error(
        `找不到包含必需列 [${STATEMENT_REQUIRED_COLS.join(', ')}] 的表头行（前 10 行内，跳过 [HISTORYDETAIL] 等标记行）`
      );
    }

    for (const { sheet, hr, colMap, headerIndex } of targetSheets) {
      const maxRow = sheet.rows.length;
      for (let rowIdx = hr + 1; rowIdx <= maxRow; rowIdx++) {
        const parsed = parseRowValues(rowValues(sheet, rowIdx), colMap, headerIndex);
        if (parsed.isEmpty) continue;
        const f = parsed.fields;
        const t = f.transaction_time;
        let monthKey;
        let tIso = null;
        let key;
        if (t) {
          monthKey = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
          tIso = toIso(t);
          key = dedupKeyNormal(
            tIso, f.debit_credit, f.amount_out, f.amount_in, f.counterparty_acct, f.abstract
          );
          const d = fmtDate(t);
          if (!report.earliestTransactionDate || d < report.earliestTransactionDate) {
            report.earliestTransactionDate = d;
          }
        } else {
          monthKey = UNPARSED_KEY;
          key = dedupKeyUnparsed(parsed.rawValues);
          report.timeParseFailed += 1;
        }
        records.push({
          id: null,
          monthKey,
          transactionTime: t,
          timeParseFailed: f.time_parse_failed,
          voucherNo: f.voucher_no,
          debitCredit: f.debit_credit,
          amountOut: f.amount_out,
          amountIn: f.amount_in,
          counterpartyAcct: f.counterparty_acct,
          counterpartyBankNo: f.counterparty_bank_no,
          counterparty: f.counterparty,
          counterpartyBankName: f.counterparty_bank_name,
          purpose: f.purpose,
          abstract: f.abstract,
          remarks: f.remarks,
          balance: f.balance,
          balanceRaw: f.balance_raw,
          sourceFile: filename,
          sourceRow: rowIdx,
          sourceSheet: sheet.name,
          batchId: 0,
          dedupKey: key,
          importedAt: ''
        });
        if (!report.perMonth[monthKey]) {
          report.perMonth[monthKey] = { total: 0, inserted: 0, duplicate: 0 };
        }
        report.perMonth[monthKey].total += 1;
      }
    }
    report.totalRows = records.length;
    report.status = 'parsed';
    return { records, report };
  } catch (e) {
    report.error = e.message;
    return { records: [], report };
  }
}

/** 归档源文件，返回相对 server 根的路径（统一用 / 分隔） */
function archiveSourceFile(buffer, filename, warnings) {
  try {
    fs.mkdirSync(STATEMENT_ARCHIVE_DIR, { recursive: true });
    let base = path.basename(filename);
    let dst = path.join(STATEMENT_ARCHIVE_DIR, base);
    if (fs.existsSync(dst)) {
      const ext = path.extname(base);
      const stem = base.slice(0, base.length - ext.length);
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
      dst = path.join(STATEMENT_ARCHIVE_DIR, `${stem}_${stamp}${ext}`);
    }
    fs.writeFileSync(dst, buffer);
    return path.relative(SERVER_ROOT, dst).split(path.sep).join('/');
  } catch (e) {
    warnings.push(`归档源文件失败（不影响导入结果）: ${e.message}`);
    return null;
  }
}

/** 把相对 server 根的路径解析为绝对路径 */
function resolveStoredPath(relPath) {
  if (!relPath) return null;
  if (path.isAbsolute(relPath)) return relPath;
  return path.join(SERVER_ROOT, relPath);
}

/**
 * 导入单个对账单文件（整批单事务）
 * @param {{buffer: Buffer, filename: string}} file
 */
async function importStatementBuffer({ buffer, filename }) {
  const { records, report } = await parseStatementBuffer(buffer, filename);
  if (report.error && report.status !== 'parsed') {
    return report;
  }

  const warnings = report.warnings;
  const storedRel = archiveSourceFile(buffer, filename, warnings);
  if (storedRel) {
    for (const rec of records) rec.sourceFile = storedRel;
  }

  const db = repo.getDb();
  try {
    const existingKeys = repo.getExistingDedupKeys(db);
    const importedAt = toIso(new Date());
    const batchSeen = new Set();
    const newRecords = [];
    for (const rec of records) {
      const pm = report.perMonth[rec.monthKey];
      if (existingKeys.has(rec.dedupKey) || batchSeen.has(rec.dedupKey)) {
        report.skippedDuplicate += 1;
        pm.duplicate += 1;
      } else {
        batchSeen.add(rec.dedupKey);
        rec.importedAt = importedAt;
        newRecords.push(rec);
        pm.inserted += 1;
      }
    }
    const { batchId, inserted } = repo.insertBatchWithRecords(db, {
      sourceFile: storedRel || filename,
      importedAt,
      report,
      records: newRecords
    });
    report.batchId = batchId;
    report.inserted = inserted;
    report.status = 'success';
    report.storedPath = storedRel;
    return report;
  } catch (e) {
    report.status = 'failed';
    report.error = e.message;
    return report;
  }
}

/** 试运行：只统计不写库 */
async function dryRunStatementBuffer({ buffer, filename }) {
  const { records, report } = await parseStatementBuffer(buffer, filename);
  if (report.error) return report;
  const db = repo.getDb();
  const existingKeys = repo.getExistingDedupKeys(db);
  const batchSeen = new Set();
  report.inserted = 0;
  report.skippedDuplicate = 0;
  for (const rec of records) {
    const pm = report.perMonth[rec.monthKey];
    if (existingKeys.has(rec.dedupKey) || batchSeen.has(rec.dedupKey)) {
      report.skippedDuplicate += 1;
      pm.duplicate += 1;
    } else {
      batchSeen.add(rec.dedupKey);
      report.inserted += 1;
      pm.inserted += 1;
    }
  }
  report.status = 'dry_run';
  return report;
}

module.exports = {
  parseStatementBuffer,
  importStatementBuffer,
  dryRunStatementBuffer,
  resolveStoredPath,
  mapStatementColumns,
  SERVER_ROOT
};
