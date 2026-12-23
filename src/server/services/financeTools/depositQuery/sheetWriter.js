/**
 * 保证金查询单 Excel 生成（exceljs 程序化重建，不依赖模板文件）
 * 版式对齐离线版 deposit_query/core/sheet_writer.py（模板实测：宋体 22 号、列宽、行高、补空行到 19 行）
 */
const ExcelJS = require('exceljs');
const { DEPOSIT_TENDERER, DEPOSIT_MIN_DATA_ROWS } = require('../config');
const { pad2, fromIso, fmtDateTime } = require('../shared/text');
const { expandEndTime, buildExportRows } = require('./filterEngine');

const SHEET_NAME = 'Sheet1';
const COL_WIDTHS = {
  A: 11.86, B: 92.19, C: 61.25, D: 49.68, E: 25.31, F: 40.95,
  G: 47.18, H: 81.45, I: 48.0, J: 41.53, K: 25.8, L: 30.64, M: 29.84
};
const HEADER_ROW = 4;
const DATA_START_ROW = 5;
const TITLE_HEIGHT = 80;
const DATA_HEIGHT = 60;
const FONT_NAME = '宋体';

const THIN = { style: 'thin', color: { argb: 'FF000000' } };
const BORDER_ALL = { left: THIN, right: THIN, top: THIN, bottom: THIN };
const BORDER_NO_BOTTOM = { left: THIN, right: THIN, top: THIN };

const ALIGN_CENTER = { horizontal: 'center', vertical: 'center', wrapText: true };
const ALIGN_LEFT = { horizontal: 'left', vertical: 'center', wrapText: true };
const ALIGN_VCENTER = { vertical: 'center' };

const HEADERS = [
  '序号', '投标单位名称', '对方账号', '交易时间', '借贷标志',
  '转出金额', '转入金额', '对方单位', '对方行号', '用途',
  '摘要', '附言', '对方行名'
];

const ILLEGAL_CHARS = /[\\/:*?"<>|\uff1a\uff0a\uff1f\uff1c\uff1e\uff5c\uff02]/g;

function fmtAmountText(amount) {
  if (amount === null || amount === undefined) return '';
  const n = Number(amount);
  if (Number.isInteger(n)) return String(n);
  return String(n);
}

function fmtCnDate(dt) {
  return `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日`;
}

function fmtCnDateTime(dt) {
  return `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日下午${pad2(dt.getHours())}时${pad2(dt.getMinutes())}分`;
}

function buildPeriodText(startTime, endTime) {
  const parts = [];
  const s = startTime ? fromIso(startTime) : null;
  const e = endTime ? fromIso(endTime) : null;
  if (s) parts.push(fmtCnDate(s));
  if (e) {
    const expanded = expandEndTime(e);
    parts.push(fmtCnDateTime(expanded));
  }
  return parts.join('至');
}

/** 生成输出文件名（清洗非法字符） */
function buildOutputFilename(projectName) {
  let cleaned = String(projectName || '').replace(ILLEGAL_CHARS, '').trim();
  cleaned = cleaned.replace(/[\x00-\x1f]/g, '').replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned) cleaned = '未命名项目';
  return `${cleaned}+保证金查询单.xlsx`;
}

function writeDataCell(ws, row, col, value, { bold = true, size = 22, numFmt } = {}) {
  const cell = ws.getCell(row, col);
  cell.value = value === undefined ? null : value;
  cell.font = { name: FONT_NAME, size, bold };
  cell.alignment = ALIGN_CENTER;
  cell.border = BORDER_ALL;
  if (numFmt) cell.numFmt = numFmt;
  return cell;
}

/**
 * 按模板版式生成保证金查询单
 * @param {object} task { params, rows }
 * @returns {Promise<Buffer>}
 */
async function generateQuerySheet(task) {
  const params = task.params || {};
  const tenderer = params.tenderer || DEPOSIT_TENDERER;
  const rows = buildExportRows(task.rows || []);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(SHEET_NAME);
  for (const [col, width] of Object.entries(COL_WIDTHS)) {
    ws.getColumn(col).width = width;
  }

  // ---------- R1 标题（合并 A1:H1） ----------
  ws.mergeCells('A1:H1');
  const c1 = ws.getCell('A1');
  c1.value = `投标保证金查询单（${tenderer}）`;
  c1.font = { name: FONT_NAME, size: 22, bold: true };
  c1.alignment = { horizontal: 'center', vertical: 'center' };

  // ---------- R2 项目名称（合并 A2:I2） ----------
  ws.mergeCells('A2:I2');
  const c2 = ws.getCell('A2');
  c2.value = `项目名称：${params.projectName || ''}`;
  c2.font = { name: FONT_NAME, size: 22, bold: true };
  c2.alignment = ALIGN_CENTER;
  c2.border = BORDER_ALL;

  // ---------- R3 元信息 ----------
  ws.mergeCells('A3:B3');
  const cA3 = ws.getCell('A3');
  cA3.value = `招标单位：${tenderer}`;
  cA3.font = { name: FONT_NAME, size: 22, bold: true };
  cA3.alignment = ALIGN_CENTER;
  cA3.border = BORDER_ALL;

  const cC3 = ws.getCell('C3');
  cC3.value = `收比选保证金金额：人民币${fmtAmountText(params.depositAmount)}元`;
  cC3.font = { name: FONT_NAME, size: 22, bold: true };
  cC3.alignment = ALIGN_LEFT;
  cC3.border = BORDER_NO_BOTTOM;

  ws.mergeCells('D3:E3');
  const cD3 = ws.getCell('D3');
  cD3.value = `项目负责人：${params.manager || ''}`;
  cD3.font = { name: FONT_NAME, size: 22, bold: true };
  cD3.alignment = ALIGN_LEFT;
  cD3.border = BORDER_NO_BOTTOM;

  ws.mergeCells('F3:H3');
  const cF3 = ws.getCell('F3');
  cF3.value = buildPeriodText(params.startTime, params.endTime);
  cF3.font = { name: FONT_NAME, size: 22, bold: true };
  cF3.alignment = ALIGN_VCENTER;
  cF3.border = BORDER_NO_BOTTOM;

  // ---------- R4 表头（13 列） ----------
  HEADERS.forEach((text, i) => {
    const col = i + 1;
    const cell = ws.getCell(HEADER_ROW, col);
    cell.value = text;
    cell.font = { name: FONT_NAME, size: 22, bold: true };
    cell.alignment = col <= 2 ? ALIGN_CENTER : ALIGN_VCENTER;
    cell.border = BORDER_NO_BOTTOM;
  });
  ws.getCell(HEADER_ROW, 6).numFmt = '#,##0.00';
  ws.getCell(HEADER_ROW, 7).numFmt = '#,##0.00';

  // ---------- R5 起数据行 ----------
  const dataRowsNeeded = Math.max(rows.length, DEPOSIT_MIN_DATA_ROWS);
  for (let i = 0; i < dataRowsNeeded; i++) {
    const rowIdx = DATA_START_ROW + i;
    ws.getRow(rowIdx).height = DATA_HEIGHT;
    const item = i < rows.length ? rows[i] : null;
    const rec = item ? item.record : null;

    // A 列序号：宋体 20 不加粗
    const seqCell = ws.getCell(rowIdx, 1);
    seqCell.value = item ? item.seq : null;
    seqCell.font = { name: FONT_NAME, size: 20, bold: false };
    seqCell.alignment = { horizontal: 'center', vertical: 'center' };
    seqCell.border = BORDER_ALL;

    // B 列投标单位名称
    writeDataCell(ws, rowIdx, 2, item ? item.bidderName : null);

    if (rec) {
      const t = fromIso(rec.transactionTime);
      const timeText = t ? fmtDateTime(t) : '';
      const mapping = {
        3: rec.counterpartyAcct || '',
        4: timeText,
        5: rec.debitCredit || '',
        8: rec.counterparty || '',
        9: rec.counterpartyBankNo || '',
        10: rec.purpose || '',
        11: rec.abstract || '',
        12: rec.remarks || '',
        13: rec.counterpartyBankName || ''
      };
      for (const [col, v] of Object.entries(mapping)) {
        writeDataCell(ws, rowIdx, Number(col), v);
      }
      writeDataCell(ws, rowIdx, 6, rec.amountOut === null || rec.amountOut === undefined ? '' : rec.amountOut, {
        numFmt: rec.amountOut === null || rec.amountOut === undefined ? undefined : '#,##0.00'
      });
      const amtIn = rec.amountIn === null || rec.amountIn === undefined ? '' : rec.amountIn;
      writeDataCell(ws, rowIdx, 7, amtIn, {
        numFmt: typeof amtIn === 'number' ? '#,##0.00' : undefined
      });
    } else {
      for (let col = 3; col <= 13; col++) {
        writeDataCell(ws, rowIdx, col, '');
      }
    }
  }

  // ---------- 行高（标题/元信息/表头） ----------
  for (let r = 1; r <= HEADER_ROW; r++) {
    ws.getRow(r).height = TITLE_HEIGHT;
  }

  const data = await wb.xlsx.writeBuffer();
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

module.exports = {
  generateQuerySheet,
  buildOutputFilename,
  buildPeriodText
};
