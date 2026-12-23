/**
 * 银行回单核对核心逻辑
 * 移植自离线版 bank_reconcile/core/reconciliation.py
 * 银行行（标准化后）vs 用友记录：金额/方向/日期/单位名/摘要 加权打分（阈值默认 60），逐行贪心匹配
 */
const ExcelJS = require('exceljs');
const AdmZip = require('adm-zip');
const { RECONCILE_MIN_SCORE } = require('../config');
const { cleanAmount, parseDate, toIso, fmtDate, fmtDateTime } = require('../shared/text');
const { readWorkbook, headerTexts, rowValues } = require('../shared/excel');
const { lcsLength } = require('../shared/fuzzy');
const { writeWorkbookBuffer, localDateToExceljs } = require('../shared/excel');

function extractCompanyName(text) {
  if (text === null || text === undefined) return '';
  const str = String(text);
  if (str === '') return '';
  const patterns = [
    /([^\s]+(?:有限公司|股份有限公司|集团|公司|厂|中心)[^\s]*)/u,
    /([^\s]+(?:建筑|工程|建设|交通|环保|清洗|服务|科技|劳务)[^\s]*(?:有限公司|公司)[^\s]*)/u
  ];
  for (const re of patterns) {
    const m = str.match(re);
    if (m && m[1]) return m[1].trim();
  }
  const words = str.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return words.slice(0, 2).join(' ');
  return str.slice(0, 20);
}

function calculateSimilarity(str1, str2) {
  if (str1 === null || str1 === undefined || str2 === null || str2 === undefined) return 0;
  const s1 = String(str1);
  const s2 = String(str2);
  if (s1 === s2) return 1;
  const lcs = lcsLength(s1, s2);
  return (2 * lcs) / (s1.length + s2.length);
}

/** Python timedelta.days 语义：向负无穷取整 */
function timedeltaDays(ms) {
  return Math.floor(ms / 86400000);
}

function calculateMatchScore(bankRec, accRec) {
  let score = 0;
  const reasons = [];

  const amountDiff = Math.abs(bankRec.amount - accRec.amount);
  if (amountDiff < 0.01) {
    score += 50;
    reasons.push('金额完全匹配');
  } else if (amountDiff < 1) {
    score += 40;
    reasons.push(`金额接近(差异${amountDiff.toFixed(2)})`);
  } else {
    reasons.push(`金额差异较大(${amountDiff.toFixed(2)})`);
  }

  if (bankRec.direction === accRec.direction) {
    score += 20;
    reasons.push('借贷方向匹配');
  } else {
    reasons.push('借贷方向不匹配');
  }

  const dateDiff = Math.abs(timedeltaDays(bankRec.transactionTime.getTime() - accRec.date.getTime()));
  if (dateDiff <= 3) {
    score += 15;
    reasons.push(`日期接近(差异${dateDiff}天)`);
  } else if (dateDiff <= 7) {
    score += 10;
    reasons.push(`日期较近(差异${dateDiff}天)`);
  } else {
    reasons.push(`日期差异较大(差异${dateDiff}天)`);
  }

  const bankCompany = extractCompanyName(bankRec.summaryMerged);
  const accCompany = extractCompanyName(accRec.abstract);
  const companySimilarity = calculateSimilarity(bankCompany, accCompany);
  if (companySimilarity > 0.8) {
    score += 15;
    reasons.push(`单位名称高度相似(${companySimilarity.toFixed(2)})`);
  } else if (companySimilarity > 0.5) {
    score += 10;
    reasons.push(`单位名称部分相似(${companySimilarity.toFixed(2)})`);
  } else {
    reasons.push(`单位名称不相似(${companySimilarity.toFixed(2)})`);
  }

  const summarySimilarity = calculateSimilarity(bankRec.summaryMerged, accRec.abstract);
  if (summarySimilarity > 0.6) {
    score += 10;
    reasons.push(`摘要内容相似(${summarySimilarity.toFixed(2)})`);
  } else if (summarySimilarity > 0.3) {
    score += 5;
    reasons.push(`摘要内容部分相似(${summarySimilarity.toFixed(2)})`);
  } else {
    reasons.push(`摘要内容不相似(${summarySimilarity.toFixed(2)})`);
  }

  return { score, reasons };
}

/** 解析用友记录 Excel（首行为表头，列：月/日/方向/借方/贷方/凭证号数/摘要） */
async function parseAccountingBuffer(buffer, filename) {
  const sheets = await readWorkbook(buffer, filename);
  if (!sheets.length) throw new Error('用友记录文件为空');
  const sheet = sheets[0];
  const headers = headerTexts(sheet, 1);
  const idx = {};
  headers.forEach((h, i) => { if (!(h in idx)) idx[h] = i; });
  const required = ['月', '日', '方向', '借方', '贷方', '凭证号数', '摘要'];
  const missing = required.filter((c) => idx[c] === undefined);
  if (missing.length) {
    throw new Error(`用友记录缺少必需列: ${missing.join(', ')}（表头位于第 1 行）`);
  }
  const rows = [];
  for (let r = 2; r <= sheet.rows.length; r++) {
    const vals = rowValues(sheet, r);
    const val = (name) => (idx[name] !== undefined && idx[name] < vals.length ? vals[idx[name]] : null);
    const debit = val('借方');
    const credit = val('贷方');
    const isBlankVal = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
    if (isBlankVal(debit) && isBlankVal(credit)) continue;
    const month = Number(String(val('月')).trim());
    const day = Number(String(val('日')).trim());
    const direction = String(val('方向') ?? '').trim();
    const amount = direction === '借' ? cleanAmount(debit) : cleanAmount(credit);
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > 31) {
      continue;
    }
    rows.push({
      month,
      day,
      direction,
      amount: amount === null ? 0 : amount,
      voucherNo: val('凭证号数') === null || val('凭证号数') === undefined ? '' : String(val('凭证号数')),
      abstract: val('摘要') === null || val('摘要') === undefined ? '' : String(val('摘要'))
    });
  }
  return rows;
}

/** 从银行交易时间推断年份（众数；并列取最小年份，对齐 pandas mode） */
function inferYear(bankRows) {
  const counts = new Map();
  for (const r of bankRows) {
    if (r.transactionTime && r.transactionTime instanceof Date) {
      const y = r.transactionTime.getFullYear();
      counts.set(y, (counts.get(y) || 0) + 1);
    }
  }
  if (!counts.size) return new Date().getFullYear();
  let bestYear = null;
  let bestCount = -1;
  for (const [y, c] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (c > bestCount) { bestYear = y; bestCount = c; }
  }
  return bestYear;
}

/**
 * 执行核对
 * @param {Array} bankRows adapters.toReconcileBankRows 产出
 * @param {Array} accountingRows parseAccountingBuffer 产出
 * @param {number} minScore
 */
function reconcile(bankRows, accountingRows, minScore = RECONCILE_MIN_SCORE) {
  const year = inferYear(bankRows);
  const accRows = accountingRows.map((r) => ({
    ...r,
    date: new Date(year, r.month - 1, r.day)
  }));

  const matches = [];
  const usedBank = new Set();
  const usedAcc = new Set();
  bankRows.forEach((bankRow, idxBank) => {
    let bestScore = 0;
    let bestMatch = null;
    let bestReasons = [];
    accRows.forEach((accRow, idxAcc) => {
      if (usedAcc.has(idxAcc)) return;
      const { score, reasons } = calculateMatchScore(bankRow, accRow);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = idxAcc;
        bestReasons = reasons;
      }
    });
    if (bestMatch !== null && bestScore >= minScore) {
      const accRow = accRows[bestMatch];
      matches.push({
        '银行回单日期': fmtDateTime(bankRow.transactionTime),
        '银行金额': bankRow.amount,
        '银行借贷': bankRow.direction,
        '银行摘要': bankRow.abstract,
        '银行附言': bankRow.remarks,
        '银行对方单位': bankRow.counterparty,
        '用友日期': fmtDate(accRow.date),
        '用友凭证号': accRow.voucherNo,
        '用友金额': accRow.amount,
        '用友借贷': accRow.direction,
        '用友摘要': accRow.abstract,
        '匹配分数': bestScore,
        '匹配原因': bestReasons.join('; ')
      });
      usedAcc.add(bestMatch);
      usedBank.add(idxBank);
    }
  });

  const unmatchedBank = [];
  bankRows.forEach((bankRow, idxBank) => {
    if (usedBank.has(idxBank)) return;
    unmatchedBank.push({
      '银行回单日期': fmtDateTime(bankRow.transactionTime),
      '银行金额': bankRow.amount,
      '银行借贷': bankRow.direction,
      '银行摘要': bankRow.abstract,
      '银行附言': bankRow.remarks,
      '银行对方单位': bankRow.counterparty
    });
  });

  const unmatchedAccounting = [];
  accRows.forEach((accRow, idxAcc) => {
    if (usedAcc.has(idxAcc)) return;
    unmatchedAccounting.push({
      '用友日期': fmtDate(accRow.date),
      '用友凭证号': accRow.voucherNo,
      '用友金额': accRow.amount,
      '用友借贷': accRow.direction,
      '用友摘要': accRow.abstract
    });
  });

  matches.sort((a, b) => b['匹配分数'] - a['匹配分数']);

  const totalBank = bankRows.length;
  const totalAcc = accRows.length;
  const matchedCount = matches.length;
  let report = `\n银行回单核对报告\n${'='.repeat(50)}\n\n数据统计:\n`;
  report += `- 银行回单总数: ${totalBank}\n`;
  report += `- 用友记录总数: ${totalAcc}\n`;
  report += `- 成功匹配: ${matchedCount}\n`;
  report += `- 未匹配银行回单: ${unmatchedBank.length}\n`;
  report += `- 未匹配用友记录: ${unmatchedAccounting.length}\n\n匹配率:\n`;
  report += `- 银行回单匹配率: ${totalBank ? ((matchedCount / totalBank) * 100).toFixed(2) : '0.00'}%\n`;
  report += `- 用友记录匹配率: ${totalAcc ? ((matchedCount / totalAcc) * 100).toFixed(2) : '0.00'}%\n\n匹配分数分布:\n`;
  if (matches.length) {
    const scores = matches.map((m) => m['匹配分数']);
    const high = scores.filter((s) => s >= 80).length;
    const medium = scores.filter((s) => s >= 60 && s < 80).length;
    const low = scores.filter((s) => s < 60).length;
    report += `- 高质量匹配(≥80分): ${high}\n`;
    report += `- 中等质量匹配(60-79分): ${medium}\n`;
    report += `- 低质量匹配(<60分): ${low}\n`;
  }

  return {
    matches,
    unmatchedBank,
    unmatchedAccounting,
    report,
    stats: {
      totalBank,
      totalAccounting: totalAcc,
      matchedCount,
      unmatchedBankCount: unmatchedBank.length,
      unmatchedAccountingCount: unmatchedAccounting.length
    }
  };
}

/** 对象数组 → 单 sheet 工作簿 */
async function rowsToWorkbookBuffer(rows, columns) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  if (!columns) columns = rows.length ? Object.keys(rows[0]) : [];
  columns.forEach((col, i) => {
    ws.getCell(1, i + 1).value = col;
  });
  rows.forEach((row, rIdx) => {
    columns.forEach((col, cIdx) => {
      const v = row[col];
      ws.getCell(rIdx + 2, cIdx + 1).value = v === undefined ? null : v;
    });
  });
  return writeWorkbookBuffer(wb);
}

/**
 * 生成导出 zip：匹配结果.xlsx / 未匹配银行回单.xlsx / 未匹配用友记录.xlsx / 核对报告.txt
 */
async function buildExportZip(taskData) {
  const zip = new AdmZip();
  const { matches, unmatchedBank, unmatchedAccounting, report } = taskData;
  if (matches && matches.length) {
    zip.addFile('匹配结果.xlsx', await rowsToWorkbookBuffer(matches));
  }
  if (unmatchedBank && unmatchedBank.length) {
    zip.addFile('未匹配银行回单.xlsx', await rowsToWorkbookBuffer(unmatchedBank));
  }
  if (unmatchedAccounting && unmatchedAccounting.length) {
    zip.addFile('未匹配用友记录.xlsx', await rowsToWorkbookBuffer(unmatchedAccounting));
  }
  zip.addFile('核对报告.txt', Buffer.from(report || '', 'utf8'));
  return zip.toBuffer();
}

module.exports = {
  extractCompanyName,
  calculateSimilarity,
  calculateMatchScore,
  parseAccountingBuffer,
  inferYear,
  reconcile,
  buildExportZip,
  rowsToWorkbookBuffer
};
