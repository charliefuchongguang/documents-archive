/**
 * 对账单中心数据仓库（复用归档系统 archive.db，表 fin_statements / fin_import_batches）
 * 移植自离线版 statement_center/core/repository.py
 */
const { getDatabase } = require('../../../database/init');
const { UNPARSED_KEY } = require('../config');
const { toIso, fromIso, pad2 } = require('../shared/text');

const RECORD_FIELDS = [
  'month_key', 'transaction_time', 'time_parse_failed', 'voucher_no',
  'debit_credit', 'amount_out', 'amount_in', 'counterparty_acct',
  'counterparty_bank_no', 'counterparty', 'counterparty_bank_name',
  'purpose', 'abstract', 'remarks', 'balance', 'balance_raw',
  'source_file', 'source_row', 'source_sheet', 'batch_id', 'dedup_key',
  'imported_at'
];

const FILTERABLE_COLS = new Set([
  'month_key', 'debit_credit', 'voucher_no', 'counterparty_acct',
  'counterparty', 'counterparty_bank_no', 'counterparty_bank_name',
  'source_file', 'batch_id', 'time_parse_failed'
]);

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

/** 数据库行 → 算法层记录（transactionTime 为本地 Date） */
function rowToRecord(row) {
  if (!row) return null;
  return {
    id: row.id,
    monthKey: row.month_key,
    transactionTime: fromIso(row.transaction_time),
    timeParseFailed: !!row.time_parse_failed,
    voucherNo: row.voucher_no,
    debitCredit: row.debit_credit,
    amountOut: row.amount_out === undefined ? null : row.amount_out,
    amountIn: row.amount_in === undefined ? null : row.amount_in,
    counterpartyAcct: row.counterparty_acct,
    counterpartyBankNo: row.counterparty_bank_no,
    counterparty: row.counterparty,
    counterpartyBankName: row.counterparty_bank_name,
    purpose: row.purpose,
    abstract: row.abstract,
    remarks: row.remarks,
    balance: row.balance,
    balanceRaw: row.balance_raw,
    sourceFile: row.source_file,
    sourceRow: row.source_row,
    sourceSheet: row.source_sheet,
    batchId: row.batch_id,
    dedupKey: row.dedup_key,
    importedAt: row.imported_at
  };
}

/** 算法层记录 → 可直接 JSON 序列化的结构（日期为无形区 ISO 文本） */
function serializeRecord(rec) {
  return {
    id: rec.id,
    monthKey: rec.monthKey,
    transactionTime: toIso(rec.transactionTime),
    timeParseFailed: !!rec.timeParseFailed,
    voucherNo: rec.voucherNo,
    debitCredit: rec.debitCredit,
    amountOut: rec.amountOut,
    amountIn: rec.amountIn,
    counterpartyAcct: rec.counterpartyAcct,
    counterpartyBankNo: rec.counterpartyBankNo,
    counterparty: rec.counterparty,
    counterpartyBankName: rec.counterpartyBankName,
    purpose: rec.purpose,
    abstract: rec.abstract,
    remarks: rec.remarks,
    balance: rec.balance,
    balanceRaw: rec.balanceRaw,
    sourceFile: rec.sourceFile,
    sourceRow: rec.sourceRow,
    sourceSheet: rec.sourceSheet,
    batchId: rec.batchId,
    dedupKey: rec.dedupKey,
    importedAt: rec.importedAt
  };
}

function getExistingDedupKeys(db) {
  const rows = db.prepare('SELECT dedup_key FROM fin_statements').all();
  return new Set(rows.map((r) => r.dedup_key));
}

/** 单事务写入批次与记录（调用方已完成判重，records 均为新增） */
function insertBatchWithRecords(db, { sourceFile, importedAt, report, records }) {
  const insertBatch = db.prepare(`
    INSERT INTO fin_import_batches
      (source_file, imported_at, total_rows, inserted, skipped_duplicate,
       time_parse_failed, status, per_month)
    VALUES (?, ?, ?, ?, ?, ?, 'success', ?)
  `);
  const placeholders = RECORD_FIELDS.map(() => '?').join(',');
  const insertRec = db.prepare(
    `INSERT OR IGNORE INTO fin_statements (${RECORD_FIELDS.join(',')}) VALUES (${placeholders})`
  );
  const run = db.transaction(() => {
    const perMonthText = JSON.stringify(report.perMonth);
    const info = insertBatch.run(
      sourceFile, importedAt, report.totalRows, records.length,
      report.skippedDuplicate, report.timeParseFailed, perMonthText
    );
    const batchId = Number(info.lastInsertRowid);
    let inserted = 0;
    for (const rec of records) {
      const r = {
        month_key: rec.monthKey,
        transaction_time: toIso(rec.transactionTime),
        time_parse_failed: rec.timeParseFailed ? 1 : 0,
        voucher_no: rec.voucherNo,
        debit_credit: rec.debitCredit,
        amount_out: rec.amountOut,
        amount_in: rec.amountIn,
        counterparty_acct: rec.counterpartyAcct,
        counterparty_bank_no: rec.counterpartyBankNo,
        counterparty: rec.counterparty,
        counterparty_bank_name: rec.counterpartyBankName,
        purpose: rec.purpose,
        abstract: rec.abstract,
        remarks: rec.remarks,
        balance: rec.balance,
        balance_raw: rec.balanceRaw,
        source_file: rec.sourceFile,
        source_row: rec.sourceRow,
        source_sheet: rec.sourceSheet,
        batch_id: batchId,
        dedup_key: rec.dedupKey,
        imported_at: rec.importedAt
      };
      const res = insertRec.run(...RECORD_FIELDS.map((f) => r[f] === undefined ? null : r[f]));
      inserted += res.changes;
    }
    return { batchId, inserted };
  });
  return run();
}

function listBatches(limit = 100) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM fin_import_batches ORDER BY id DESC LIMIT ?
  `).all(limit);
  return rows.map((r) => {
    let perMonth = {};
    try { perMonth = JSON.parse(r.per_month || '{}'); } catch { /* ignore */ }
    if (perMonth && !Array.isArray(perMonth) && typeof perMonth === 'object') {
      // 兼容 Python 端 sorted(per_month.items()) 的文本形态；JS 端统一为对象
    }
    return {
      id: r.id,
      sourceFile: r.source_file,
      sourceName: String(r.source_file || '').split('/').pop(),
      importedAt: r.imported_at,
      totalRows: r.total_rows,
      inserted: r.inserted,
      skippedDuplicate: r.skipped_duplicate,
      timeParseFailed: r.time_parse_failed,
      status: r.status,
      perMonth
    };
  });
}

function deleteBatch(batchId) {
  const db = getDb();
  const run = db.transaction(() => {
    const info = db.prepare('DELETE FROM fin_statements WHERE batch_id = ?').run(batchId);
    db.prepare('DELETE FROM fin_import_batches WHERE id = ?').run(batchId);
    return info.changes;
  });
  return run();
}

function monthKeysBetween(start, end) {
  const keys = [];
  let cur = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(end.getFullYear(), end.getMonth(), 1);
  while (cur <= last) {
    keys.push(`${cur.getFullYear()}-${pad2(cur.getMonth() + 1)}`);
    cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
  }
  return keys;
}

/**
 * 按时间范围查询（对齐 repository.query_records）
 * @param {Date} startTime 起始（含）
 * @param {Date} endTime 截止（含）
 * @param {object} [filters] 等值或 _gt/_lt/_like 过滤
 */
function queryRecords(startTime, endTime, filters = {}) {
  const db = getDb();
  let start = startTime;
  let end = endTime;
  if (start > end) { const t = start; start = end; end = t; }
  const mk = monthKeysBetween(start, end);
  if (!mk.length) return [];
  const where = [
    `month_key IN (${mk.map(() => '?').join(',')})`,
    'transaction_time BETWEEN ? AND ?'
  ];
  const params = [...mk, toIso(start), toIso(end)];
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v === undefined || v === null || v === '') continue;
      if (k.endsWith('_gt') && ['amount_in', 'amount_out', 'balance'].includes(k.slice(0, -3))) {
        where.push(`${k.slice(0, -3)} > ?`);
        params.push(Number(v));
      } else if (k.endsWith('_lt') && ['amount_in', 'amount_out', 'balance'].includes(k.slice(0, -3))) {
        where.push(`${k.slice(0, -3)} < ?`);
        params.push(Number(v));
      } else if (k.endsWith('_like') && FILTERABLE_COLS.has(k.slice(0, -5))) {
        where.push(`${k.slice(0, -5)} LIKE ?`);
        params.push(`%${v}%`);
      } else if (FILTERABLE_COLS.has(k)) {
        where.push(`${k} = ?`);
        params.push(v);
      }
    }
  }
  const sql = `SELECT id, ${RECORD_FIELDS.join(', ')} FROM fin_statements
    WHERE ${where.join(' AND ')} ORDER BY transaction_time, id`;
  return db.prepare(sql).all(...params).map(rowToRecord);
}

/** UI 列表分页查询（不强制时间范围） */
function listRecords({ monthKey, keyword, debitCredit, batchId, start, end, page = 1, pageSize = 50 } = {}) {
  const db = getDb();
  const where = [];
  const params = [];
  if (monthKey) { where.push('month_key = ?'); params.push(monthKey); }
  if (debitCredit) { where.push('debit_credit = ?'); params.push(debitCredit); }
  if (batchId) { where.push('batch_id = ?'); params.push(Number(batchId)); }
  if (start) { where.push('transaction_time >= ?'); params.push(toIso(fromIso(start))); }
  if (end) { where.push('transaction_time <= ?'); params.push(toIso(fromIso(end))); }
  if (keyword) {
    const like = `%${keyword}%`;
    where.push('(counterparty LIKE ? OR abstract LIKE ? OR remarks LIKE ? OR voucher_no LIKE ? OR counterparty_acct LIKE ?)');
    params.push(like, like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM fin_statements ${whereSql}`).get(...params).c;
  const size = Math.min(Math.max(Number(pageSize) || 50, 1), 500);
  const p = Math.max(Number(page) || 1, 1);
  const rows = db.prepare(`
    SELECT id, ${RECORD_FIELDS.join(', ')} FROM fin_statements
    ${whereSql} ORDER BY transaction_time DESC, id DESC LIMIT ? OFFSET ?
  `).all(...params, size, (p - 1) * size);
  return { total, page: p, pageSize: size, records: rows.map(rowToRecord) };
}

function queryMonth(monthKey) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT id, ${RECORD_FIELDS.join(', ')} FROM fin_statements
    WHERE month_key = ? ORDER BY transaction_time, id
  `).all(monthKey);
  return rows.map(rowToRecord);
}

function getStatistics() {
  const db = getDb();
  const totalRecords = db.prepare('SELECT COUNT(*) AS c FROM fin_statements').get().c;
  const monthCount = db.prepare(
    'SELECT COUNT(DISTINCT month_key) AS c FROM fin_statements WHERE month_key != ?'
  ).get(UNPARSED_KEY).c;
  const range = db.prepare(
    'SELECT MIN(transaction_time) AS mn, MAX(transaction_time) AS mx FROM fin_statements WHERE transaction_time IS NOT NULL'
  ).get();
  const unparsedCount = db.prepare(
    'SELECT COUNT(*) AS c FROM fin_statements WHERE time_parse_failed = 1'
  ).get().c;
  const monthRows = db.prepare(`
    SELECT month_key, COUNT(*) AS count, MIN(transaction_time) AS min_time,
           MAX(transaction_time) AS max_time, MAX(imported_at) AS last_imported
    FROM fin_statements GROUP BY month_key
  `).all();
  const sourceRows = db.prepare(`
    SELECT month_key, GROUP_CONCAT(DISTINCT source_file) AS files
    FROM fin_statements GROUP BY month_key
  `).all();
  const sourceMap = {};
  for (const r of sourceRows) {
    sourceMap[r.month_key] = r.files ? String(r.files).split(',') : [];
  }
  const months = monthRows.map((r) => ({
    monthKey: r.month_key,
    count: r.count,
    minTime: r.min_time,
    maxTime: r.max_time,
    sourceFiles: sourceMap[r.month_key] || [],
    lastImported: r.last_imported
  }));
  months.sort((a, b) => {
    const ua = a.monthKey === UNPARSED_KEY ? 1 : 0;
    const ub = b.monthKey === UNPARSED_KEY ? 1 : 0;
    if (ua !== ub) return ua - ub;
    return a.monthKey < b.monthKey ? -1 : (a.monthKey > b.monthKey ? 1 : 0);
  });
  return {
    totalRecords,
    monthCount,
    earliestTime: range ? range.mn : null,
    latestTime: range ? range.mx : null,
    unparsedCount,
    months
  };
}

function deleteMonth(monthKey) {
  const db = getDb();
  return db.prepare('DELETE FROM fin_statements WHERE month_key = ?').run(monthKey).changes;
}

module.exports = {
  RECORD_FIELDS,
  getDb,
  rowToRecord,
  serializeRecord,
  getExistingDedupKeys,
  insertBatchWithRecords,
  listBatches,
  deleteBatch,
  monthKeysBetween,
  queryRecords,
  listRecords,
  queryMonth,
  getStatistics,
  deleteMonth
};
