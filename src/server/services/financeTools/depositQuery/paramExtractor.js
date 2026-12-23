/**
 * 保证金查询参数提取器（从查询信息 Excel 提取，纯逻辑）
 * 移植自离线版 deposit_query/core/param_extractor.py
 */
const { DEPOSIT_TENDERER } = require('../config');
const { readWorkbook } = require('../shared/excel');

const TITLE_KEYWORD = '保证金查询单';
const BIDDER_HEADER = '投标单位名称';
const KEYVALUE_SCAN_ROWS = 10;
const LABEL_SCAN_ROWS = 20;

const CN_DATE_SOURCE = '(\\d{4})\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日';
const CN_TIME_RE = /(上午|下午)?\s*(\d{1,2})\s*时\s*(\d{1,2})\s*分/;
const AMOUNT_RE = /(\d[\d,]*(?:\.\d+)?)/;

function normText(value) {
  if (value === null || value === undefined) return '';
  const text = String(value).replace(/\u3000/g, ' ').trim();
  return text.replace(/：/g, ':');
}

function collectTexts(sheet, maxRows) {
  const texts = [];
  let nonEmpty = false;
  const limit = Math.min(maxRows, sheet.rows.length);
  for (let r = 1; r <= limit; r++) {
    const row = sheet.rows[r - 1] || [];
    for (const v of row) {
      if (v === null || v === undefined) continue;
      nonEmpty = true;
      const text = normText(v);
      if (text) texts.push(text);
    }
  }
  return { texts, nonEmpty };
}

function locateHeader(sheet, maxRows = KEYVALUE_SCAN_ROWS) {
  const limit = Math.min(maxRows, sheet.rows.length);
  for (let r = 1; r <= limit; r++) {
    const row = sheet.rows[r - 1] || [];
    for (let c = 0; c < row.length; c++) {
      if (normText(row[c]) === BIDDER_HEADER) return { row: r, col: c + 1 };
    }
  }
  return null;
}

function selectSheet(sheets) {
  let fallback = null;
  for (const sheet of sheets) {
    let headerPos = null;
    try { headerPos = locateHeader(sheet); } catch { headerPos = null; }
    if (headerPos) return sheet;
    let firstRowNonEmpty = false;
    try { firstRowNonEmpty = collectTexts(sheet, 1).nonEmpty; } catch { firstRowNonEmpty = false; }
    if (fallback === null && firstRowNonEmpty) fallback = sheet;
  }
  return fallback;
}

function parseAmount(text) {
  const m = String(text || '').match(AMOUNT_RE);
  if (!m) return null;
  const value = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  return String(text).includes('万元') ? value * 10000 : value;
}

function parsePeriod(text) {
  const idx = text.indexOf('至');
  const startSeg = idx >= 0 ? text.slice(0, idx) : text;
  const endSeg = idx >= 0 ? text.slice(idx + 1) : text;
  const startMatch = new RegExp(CN_DATE_SOURCE).exec(startSeg);
  const endMatches = [...endSeg.matchAll(new RegExp(CN_DATE_SOURCE, 'g'))];
  if (!startMatch || !endMatches.length) return ['', ''];
  const startText = `${Number(startMatch[1]).toString().padStart(4, '0')}-${String(Number(startMatch[2])).padStart(2, '0')}-${String(Number(startMatch[3])).padStart(2, '0')}`;
  const endMatch = endMatches[endMatches.length - 1];
  const endText = `${Number(endMatch[1]).toString().padStart(4, '0')}-${String(Number(endMatch[2])).padStart(2, '0')}-${String(Number(endMatch[3])).padStart(2, '0')}`;
  const tail = endSeg.slice(endMatch.index + endMatch[0].length);
  const timeMatch = tail.match(CN_TIME_RE);
  if (!timeMatch) return [startText, endText];
  const meridiem = timeMatch[1];
  let hour = Number(timeMatch[2]);
  const minute = Number(timeMatch[3]);
  if (meridiem === '下午' && hour < 12) hour += 12;
  else if (meridiem === '上午' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return [startText, endText];
  return [startText, `${endText} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`];
}

function scanLabels(sheet, headerRow) {
  let scanRows = KEYVALUE_SCAN_ROWS;
  if (headerRow !== null && headerRow !== undefined) {
    scanRows = Math.max(scanRows, Math.min(headerRow - 1, LABEL_SCAN_ROWS));
  }
  return collectTexts(sheet, scanRows).texts;
}

function extractFields(texts, warnings) {
  let project = '';
  let amount = null;
  let manager = '';
  for (const text of texts) {
    if (text.includes(BIDDER_HEADER)) continue;
    if (text.includes('项目名称') && !project) {
      if (text.includes(':')) project = text.split(':').slice(1).join(':').trim();
      continue;
    }
    if (text.includes('保证金金额') && amount === null) {
      amount = parseAmount(text);
      continue;
    }
    if (text.includes('项目负责人') && !manager) {
      if (text.includes(':')) manager = text.split(':').slice(1).join(':').trim();
      continue;
    }
    if (text.includes('招标单位') && text.includes(':')) {
      const tenderer = text.split(':').slice(1).join(':').trim();
      if (tenderer && tenderer !== DEPOSIT_TENDERER) {
        warnings.push(`文件中的招标单位为「${tenderer}」，与本工具配置的「${DEPOSIT_TENDERER}」不一致，请确认文件是否正确`);
      }
    }
  }
  return { project, amount, manager };
}

function extractBidders(sheet, headerPos) {
  if (!headerPos) return [];
  const { row: headerRow, col: headerCol } = headerPos;
  const bidders = [];
  const seen = new Set();
  const maxRow = Math.min(sheet.rows.length, headerRow + 2000);
  for (let r = headerRow + 1; r <= maxRow; r++) {
    const row = sheet.rows[r - 1] || [];
    const name = normText(row[headerCol - 1]);
    if (!name) break;
    if (!seen.has(name)) {
      seen.add(name);
      bidders.push(name);
    }
  }
  return bidders;
}

/**
 * 从查询信息 Excel 提取保证金查询参数
 * @returns {Promise<{projectName, depositAmount, manager, startText, endText, bidders, warnings}>}
 */
async function extractDepositParams(buffer, filename) {
  let sheets;
  try {
    sheets = await readWorkbook(buffer, filename);
  } catch (e) {
    throw new Error(`无法读取文件：${e.message}`);
  }
  const sheet = selectSheet(sheets);
  if (!sheet) throw new Error('文件格式不符：文件中没有可用的工作表');

  const { texts } = collectTexts(sheet, KEYVALUE_SCAN_ROWS);
  if (!texts.some((t) => t.includes(TITLE_KEYWORD))) {
    throw new Error('文件格式不符：未找到「保证金查询单」标题，请选择本工具导出的查询单或同版式查询信息文件');
  }
  const headerPos = locateHeader(sheet);
  if (!headerPos) {
    throw new Error('文件格式不符：未找到「投标单位名称」表头，无法定位名单');
  }
  const labelTexts = scanLabels(sheet, headerPos.row);
  const warnings = [];
  const { project, amount, manager } = extractFields(labelTexts, warnings);
  if (amount === null && labelTexts.some((t) => t.includes('保证金金额'))) {
    warnings.push('保证金金额未能解析为数字，请手动填写');
  }
  if (!manager && labelTexts.some((t) => t.includes('项目负责人'))) {
    warnings.push('未能提取项目负责人，请手动填写');
  }
  let startText = '';
  let endText = '';
  for (const text of labelTexts) {
    const hasDate = new RegExp(CN_DATE_SOURCE).test(text);
    if (!hasDate) continue;
    const [s, e] = parsePeriod(text);
    if (s && e) { startText = s; endText = e; break; }
    if (s && !startText) startText = s;
    if (e && !endText) endText = e;
  }
  const bidders = extractBidders(sheet, headerPos);
  if (!bidders.length) warnings.push('未提取到投标单位名单，请手动添加');

  const missing = [];
  if (!project) missing.push('项目名称');
  if (amount === null) missing.push('保证金金额');
  if (!manager) missing.push('项目负责人');
  if (!startText) missing.push('缴纳起始时间');
  if (!endText) missing.push('缴纳截止时间');
  if (!bidders.length) missing.push('投标单位名单');
  if (missing.length) {
    throw new Error(`文件中缺少以下必需信息：${missing.join('、')}，请检查文件或手动补充`);
  }
  return {
    projectName: project,
    depositAmount: amount,
    manager,
    startText,
    endText,
    bidders,
    warnings
  };
}

module.exports = { extractDepositParams, parsePeriod, parseAmount };
