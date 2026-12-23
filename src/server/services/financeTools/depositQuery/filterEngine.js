/**
 * 保证金查询单筛选与归属引擎（纯函数）
 * 移植自离线版 deposit_query/core/filter_engine.py
 *
 * 筛选规则（附言/摘要仅展示，不参与筛选与归属）：
 * 1. 借贷标志 == '贷'
 * 2. abs(转入金额 - 保证金金额) <= DEPOSIT_AMOUNT_TOLERANCE
 * 3. start_time <= 交易时间 <= end_time（闭区间）
 * 归属：单家全部归属；多家按对方单位与投标单位名模糊打分，>=80 且领先次高 >=5 自动归属，否则待确认
 */
const {
  DEPOSIT_AMOUNT_TOLERANCE,
  DEPOSIT_ASSIGN_THRESHOLD,
  DEPOSIT_LEAD_MARGIN
} = require('../config');
const { parseDate, toIso } = require('../shared/text');
const { tokenSetRatio, partialRatio } = require('../shared/fuzzy');

const STATUS_MATCHED = 'matched';
const STATUS_PENDING = 'pending';
const STATUS_UNPAID = 'unpaid';
const STATUS_IGNORED = 'ignored';
const PENDING_GROUP_NAME = '待确认';

function expandEndTime(endTime) {
  if (!endTime) return null;
  if (endTime.getHours() === 0 && endTime.getMinutes() === 0
    && endTime.getSeconds() === 0 && endTime.getMilliseconds() === 0) {
    return new Date(endTime.getFullYear(), endTime.getMonth(), endTime.getDate(), 23, 59, 59);
  }
  return endTime;
}

const TIME_PART_RE = /\d{1,2}\s*[:：]\s*\d{1,2}/;
const SECOND_PART_RE = /\d{1,2}\s*[:：]\s*\d{1,2}\s*[:：]\s*\d{1,2}/;

function hasTimePart(text) {
  if (TIME_PART_RE.test(text)) return true;
  return text.includes('时') && text.includes('分');
}

function hasSecondPart(text) {
  if (SECOND_PART_RE.test(text)) return true;
  return text.includes('分') && text.includes('秒');
}

/** 按用户原始输入定型起始时间（纯日期当日 00:00:00） */
function resolveStartTime(rawText) {
  const text = String(rawText === null || rawText === undefined ? '' : rawText).trim();
  if (!text) throw new Error('起始时间不能为空');
  const dt = parseDate(text);
  if (!dt) throw new Error(`无法解析起始时间：${rawText}`);
  dt.setMilliseconds(0);
  return dt;
}

/** 按用户原始输入定型截止时间：纯日期→当日 23:59:59；精确到分钟→HH:MM:59；含秒→原值 */
function resolveEndTime(rawText) {
  const text = String(rawText === null || rawText === undefined ? '' : rawText).trim();
  if (!text) throw new Error('截止时间不能为空');
  let dt = parseDate(text);
  if (!dt) throw new Error(`无法解析截止时间：${rawText}`);
  dt = new Date(dt.getTime());
  dt.setMilliseconds(0);
  if (!hasTimePart(text)) {
    return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 23, 59, 59);
  }
  if (!hasSecondPart(text)) {
    return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), dt.getHours(), dt.getMinutes(), 59);
  }
  return dt;
}

/** 对方单位 vs 投标单位名 模糊得分：token_set_ratio 为主，partial_ratio*0.9 辅助 */
function scoreBidder(counterparty, bidder) {
  const cp = String(counterparty || '').trim();
  const bd = String(bidder || '').trim();
  if (!cp || !bd) return 0;
  const primary = tokenSetRatio(cp, bd);
  const auxiliary = partialRatio(cp.toLowerCase(), bd.toLowerCase()) * 0.9;
  return Math.max(primary, auxiliary);
}

/** 对账单记录统一成含 Date transactionTime 的结构 */
function normalizeRecord(r) {
  const t = r.transactionTime instanceof Date ? r.transactionTime : (r.transactionTime ? parseDate(r.transactionTime) : null);
  return { ...r, transactionTime: t };
}

/** 序列化记录供 JSON 落库（日期 → 无形区 ISO 字符串） */
function serializeRecordForTask(r) {
  if (!r) return null;
  return {
    ...r,
    transactionTime: r.transactionTime instanceof Date ? toIso(r.transactionTime) : (r.transactionTime || null)
  };
}

/**
 * 筛选保证金转入记录并归属到投标单位
 * @param {Array} records 对账单记录
 * @param {{startTime: Date, endTime: Date, depositAmount: number, bidders: string[]}} params
 */
function filterAndAssign(records, params) {
  const report = {
    rows: [],
    warnings: [],
    hitCount: 0,
    matchedCount: 0,
    pendingCount: 0,
    unpaidCount: 0
  };
  const list = (records || []).map(normalizeRecord);
  const startTime = params.startTime || null;
  const endTime = expandEndTime(params.endTime || null);
  const amount = Number(params.depositAmount || 0);
  const bidders = (params.bidders || []).map((b) => String(b || '').trim()).filter(Boolean);

  // ---------- 1. 过滤 ----------
  const hits = [];
  for (const r of list) {
    if (r.debitCredit !== '贷') continue;
    if (r.amountIn === null || r.amountIn === undefined
      || Math.abs(r.amountIn - amount) > DEPOSIT_AMOUNT_TOLERANCE + 1e-9) continue;
    if (!r.transactionTime) {
      report.warnings.push(
        `来源[${r.sourceFile}]第${r.sourceRow}行：金额与借贷标志符合保证金特征，但交易时间解析失败，未纳入查询结果`
      );
      continue;
    }
    if (startTime && r.transactionTime < startTime) continue;
    if (endTime && r.transactionTime > endTime) continue;
    hits.push(r);
  }
  report.hitCount = hits.length;

  // ---------- 2. 归属 ----------
  const assigned = {};
  for (const b of bidders) assigned[b] = [];
  const pending = [];
  for (const r of hits) {
    if (bidders.length === 0) {
      pending.push({ record: r, bestName: null, bestScore: 0, reason: '未配置投标单位名单' });
      report.pendingCount += 1;
      report.warnings.push(
        `来源[${r.sourceFile}]第${r.sourceRow}行 未配置投标单位名单，无法自动归属，需人工确认`
      );
      continue;
    }
    if (bidders.length === 1) {
      assigned[bidders[0]].push({ record: r, score: 100 });
      report.matchedCount += 1;
      continue;
    }
    const scores = bidders.map((b, idx) => ({ name: b, score: scoreBidder(r.counterparty, b), idx }));
    scores.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
    const best = scores[0];
    const secondScore = scores[1].score;
    const qualified = scores.filter((s) => s.score >= DEPOSIT_ASSIGN_THRESHOLD);
    if (best.score >= DEPOSIT_ASSIGN_THRESHOLD
      && (qualified.length === 1 || best.score - secondScore >= DEPOSIT_LEAD_MARGIN)) {
      assigned[best.name].push({ record: r, score: best.score });
      report.matchedCount += 1;
    } else {
      const reason = `最高匹配分 ${best.score.toFixed(0)}（${best.name}），未达阈值或与次高分差距不足，需人工确认`;
      pending.push({ record: r, bestName: best.name, bestScore: best.score, reason });
      report.pendingCount += 1;
      report.warnings.push(
        `来源[${r.sourceFile}]第${r.sourceRow}行 对方单位「${r.counterparty || ''}」无法自动归属：${reason}`
      );
    }
  }

  // ---------- 3. 组装 ----------
  const rows = [];
  let seq = 0;
  for (const bidder of bidders) {
    const recs = assigned[bidder] || [];
    if (!recs.length) {
      seq += 1;
      rows.push({
        seq,
        bidderName: bidder,
        record: null,
        status: STATUS_UNPAID,
        confidence: null,
        note: '未查询到缴纳记录'
      });
      report.unpaidCount += 1;
      continue;
    }
    for (const { record, score } of recs) {
      seq += 1;
      rows.push({
        seq,
        bidderName: bidder,
        record: serializeRecordForTask(record),
        status: STATUS_MATCHED,
        confidence: score,
        note: ''
      });
    }
  }
  for (const p of pending) {
    seq += 1;
    rows.push({
      seq,
      bidderName: PENDING_GROUP_NAME,
      record: serializeRecordForTask(p.record),
      status: STATUS_PENDING,
      confidence: p.bestScore,
      note: p.reason
    });
  }
  report.rows = rows;
  return report;
}

/** 组装导出/展示行：过滤已忽略记录并重排序号（返回副本） */
function buildExportRows(rows) {
  const exportRows = [];
  let seq = 0;
  for (const row of rows || []) {
    if (row.status === STATUS_IGNORED) continue;
    seq += 1;
    exportRows.push({ ...row, seq });
  }
  return exportRows;
}

/**
 * 重新组装行：按投标单位顺序排列，未缴纳补占位行，待确认/已忽略置末尾
 * 对齐 preview_page._reassemble_rows
 */
function reassembleRows(rows, bidders) {
  const bidderList = (bidders || []).slice();
  const byBidder = {};
  for (const b of bidderList) byBidder[b] = [];
  const pendingRows = [];
  const ignoredRows = [];
  for (const row of rows || []) {
    if (row.status === STATUS_IGNORED) ignoredRows.push(row);
    else if (row.status === STATUS_PENDING) pendingRows.push(row);
    else if (row.status === STATUS_UNPAID) continue;
    else if (Object.prototype.hasOwnProperty.call(byBidder, row.bidderName)) byBidder[row.bidderName].push(row);
    else pendingRows.push(row);
  }
  const newRows = [];
  let seq = 0;
  for (const bidder of bidderList) {
    const recs = byBidder[bidder];
    if (!recs.length) {
      seq += 1;
      newRows.push({
        seq,
        bidderName: bidder,
        record: null,
        status: STATUS_UNPAID,
        confidence: null,
        note: '未查询到缴纳记录'
      });
      continue;
    }
    for (const r of recs) {
      seq += 1;
      newRows.push({ ...r, seq });
    }
  }
  for (const r of [...pendingRows, ...ignoredRows]) {
    seq += 1;
    newRows.push({ ...r, seq });
  }
  return newRows;
}

/** 对单行执行归属/忽略操作后整体重排 */
function applyManualAction(rows, bidders, seq, action, bidderName) {
  const list = (rows || []).map((r) => ({ ...r }));
  const row = list.find((r) => Number(r.seq) === Number(seq));
  if (!row) throw new Error('记录不存在，可能已被其他操作更新，请刷新');
  if (row.status !== STATUS_PENDING && row.status !== STATUS_IGNORED) {
    throw new Error('仅待确认或已忽略记录需要指定归属或忽略');
  }
  if (action === 'ignore') {
    row.status = STATUS_IGNORED;
    row.note = '人工忽略（与本项目无关，不写入查询单）';
  } else {
    const target = String(bidderName || '').trim();
    if (!target || !(bidders || []).includes(target)) {
      throw new Error('指定的投标单位不在名单中');
    }
    row.bidderName = target;
    row.status = STATUS_MATCHED;
    row.note = '人工指定归属';
  }
  return reassembleRows(list, bidders);
}

module.exports = {
  STATUS_MATCHED,
  STATUS_PENDING,
  STATUS_UNPAID,
  STATUS_IGNORED,
  PENDING_GROUP_NAME,
  expandEndTime,
  resolveStartTime,
  resolveEndTime,
  scoreBidder,
  filterAndAssign,
  buildExportRows,
  reassembleRows,
  applyManualAction
};
