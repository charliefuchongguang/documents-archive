/**
 * 回款关联 Excel 写入：匹配报告导出、台账到账时间回写（生成新文件）、银行对账单标记（生成新文件）
 * 移植自离线版 payment_match/core/excel_writer.py（Web 版不覆盖原文件，返回新文件 buffer）
 */
const path = require('path');
const ExcelJS = require('exceljs');
const { LEDGER_REQUIRED_COLS, BANK_REQUIRED_COLS } = require('../config');
const { normalizeForMatch, fromIso } = require('../shared/text');
const { localDateToExceljs, writeWorkbookBuffer } = require('../shared/excel');

const THIN = { style: 'thin', color: { argb: 'FF000000' } };
const BORDER_ALL = { left: THIN, right: THIN, top: THIN, bottom: THIN };

function isUpdatable(mr) {
  if (!mr || !mr.isConfirmed) return false;
  if (!['matched', 'pending'].includes(mr.status)) return false;
  if (!mr.ledgerRecord || !mr.bankRecord) return false;
  return !!fromIso(mr.bankRecord.transactionTime);
}

function bankTime(mr) {
  return fromIso(mr.bankRecord.transactionTime);
}

/** 更新摘要（确认弹窗显示） */
function getUpdateSummary(results) {
  const updatable = (results || []).filter(isUpdatable);
  const fileCounts = new Map();
  let matchedCount = 0;
  let pendingConfirmedCount = 0;
  for (const mr of updatable) {
    const fp = mr.ledgerRecord.filePath;
    fileCounts.set(fp, (fileCounts.get(fp) || 0) + 1);
    if (mr.status === 'matched') matchedCount += 1;
    else if (mr.status === 'pending') pendingConfirmedCount += 1;
  }
  return {
    files: [...fileCounts.entries()].map(([fp, cnt]) => ({
      filePath: fp,
      fileName: path.basename(fp),
      count: cnt
    })),
    totalCount: updatable.length,
    matchedCount,
    pendingConfirmedCount
  };
}

function displayWidth(value) {
  if (value === null || value === undefined || value === '') return 0;
  const str = value instanceof Date
    ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    : String(value);
  let len = 0;
  for (const ch of str) len += ch.codePointAt(0) > 127 ? 2 : 1;
  return len;
}

const REPORT_HEADERS = [
  '交易时间', '对方单位', '转入金额', '业主单位', '合同名称',
  '子项目名称', '咨询费金额', '置信度', '匹配原因', '台账来源'
];

function createReportSheet(wb, sheetName, records, headerColor) {
  const ws = wb.addWorksheet(sheetName);
  const headerFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${headerColor}` } };
  REPORT_HEADERS.forEach((header, i) => {
    const cell = ws.getCell(1, i + 1);
    cell.value = header;
    cell.font = { bold: true, color: { argb: 'FF000000' } };
    cell.fill = headerFill;
    cell.alignment = { horizontal: 'center', vertical: 'center', wrapText: true };
    cell.border = BORDER_ALL;
  });

  const fillGreen = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC6EFCE' } };
  const fillOrange = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEB9C' } };
  const fillRed = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } };
  const dataAlign = { horizontal: 'left', vertical: 'center', wrapText: true };
  const centerAlign = { horizontal: 'center', vertical: 'center' };

  records.forEach((mr, idx) => {
    const rowIdx = idx + 2;
    const bank = mr.bankRecord || {};
    const ledger = mr.ledgerRecord || null;
    const t = bank.transactionTime ? fromIso(bank.transactionTime) : null;
    const confidence = mr.confidence ? Math.round(mr.confidence * 10) / 10 : 0;
    const rowData = [
      t ? localDateToExceljs(t) : '',
      bank.counterparty || '',
      bank.amount === null || bank.amount === undefined ? '' : bank.amount,
      ledger ? (ledger.owner || '') : '',
      ledger ? (ledger.contractName || '') : '',
      ledger ? (ledger.subProjectName || '') : '',
      ledger && ledger.feeAmount !== null && ledger.feeAmount !== undefined ? ledger.feeAmount : null,
      confidence,
      mr.matchReason || '',
      ledger ? path.basename(ledger.filePath || '') : ''
    ];
    rowData.forEach((value, cIdx) => {
      const colIdx = cIdx + 1;
      const cell = ws.getCell(rowIdx, colIdx);
      cell.border = BORDER_ALL;
      if (colIdx === 1) {
        cell.value = value;
        cell.alignment = centerAlign;
        cell.numFmt = 'yyyy-mm-dd';
      } else if (colIdx === 3) {
        cell.value = value;
        cell.alignment = { horizontal: 'right', vertical: 'center' };
        cell.numFmt = '#,##0.00';
      } else if (colIdx === 7) {
        cell.value = value;
        cell.alignment = { horizontal: 'right', vertical: 'center' };
        if (value !== null && value !== undefined) cell.numFmt = '#,##0.00';
      } else if (colIdx === 8) {
        cell.value = confidence;
        cell.alignment = centerAlign;
        cell.numFmt = '0.0';
        if (confidence >= 80) cell.fill = fillGreen;
        else if (confidence >= 50) cell.fill = fillOrange;
        else cell.fill = fillRed;
      } else {
        cell.value = value;
        cell.alignment = dataAlign;
      }
    });
  });

  // 自动调整列宽（中文按 2 单位）
  for (let col = 1; col <= REPORT_HEADERS.length; col++) {
    let maxLen = 0;
    ws.getColumn(col).eachCell({ includeEmpty: false }, (cell) => {
      const len = displayWidth(cell.value);
      if (len > maxLen) maxLen = len;
    });
    const width = Math.min(Math.max(maxLen * 0.6 + 2, 8), 60);
    ws.getColumn(col).width = width;
  }
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

/** 导出匹配结果报告（3 个 sheet：已匹配 / 待确认 / 未匹配） */
async function exportReportBuffer(results) {
  const list = results || [];
  const matched = list.filter((mr) => mr.status === 'matched' && mr.isConfirmed);
  const pending = list.filter((mr) => mr.status === 'pending');
  const unmatched = list.filter((mr) => mr.status === 'unmatched');
  const wb = new ExcelJS.Workbook();
  createReportSheet(wb, '已匹配', matched, 'C6EFCE');
  createReportSheet(wb, '待确认', pending, 'FFEB9C');
  createReportSheet(wb, '未匹配', unmatched, 'FFC7CE');
  return writeWorkbookBuffer(wb);
}

/* ==================== 台账回写 / 银行对账单标记 ==================== */

function findHeaderRowOnWorksheet(ws, requiredCols, maxRows = 10) {
  const limit = Math.min(maxRows, ws.rowCount || 0);
  for (let r = 1; r <= limit; r++) {
    const row = ws.getRow(r);
    const vals = [];
    for (let c = 1; c <= row.cellCount; c++) {
      const v = row.getCell(c).value;
      vals.push(v === null || v === undefined ? '' : String(v).trim());
    }
    if (requiredCols.every((col) => vals.includes(col))) return r;
  }
  return 0;
}

function findActualDateCol(ws, headerRow) {
  const target = normalizeForMatch('咨询费到账时间');
  const row = ws.getRow(headerRow);
  const cellCount = Math.max(row.cellCount, ws.columnCount || 0);
  for (let c = 1; c <= cellCount; c++) {
    const v = row.getCell(c).value;
    if (v === null || v === undefined) continue;
    const norm = normalizeForMatch(String(v).trim());
    if (norm === target || norm.includes(target) || target.includes(norm)) return c;
  }
  return 0;
}

/**
 * 回写台账到账时间（内存中修改原文件副本）
 * @param {Map<string, Buffer>} originalFiles filePath → 原始文件 buffer
 * @returns {{updatedFiles: Array<{filePath, fileName, count, buffer}>, totalUpdated: number, errors: string[]}}
 */
async function updateLedgerFiles(results, originalFiles) {
  const out = { updatedFiles: [], totalUpdated: 0, errors: [] };
  const updatable = (results || []).filter(isUpdatable);
  if (!updatable.length) return out;
  const groups = new Map();
  for (const mr of updatable) {
    const fp = mr.ledgerRecord.filePath;
    if (!groups.has(fp)) groups.set(fp, []);
    groups.get(fp).push(mr);
  }
  for (const [filePath, records] of groups) {
    const original = originalFiles.get(filePath);
    if (!original) {
      out.errors.push(`找不到台账原文件，无法回写: ${path.basename(filePath)}`);
      continue;
    }
    try {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(original);
      const sheetGroups = new Map();
      for (const mr of records) {
        const sn = mr.ledgerRecord.sheetName || (wb.worksheets[0] ? wb.worksheets[0].name : null);
        if (!sheetGroups.has(sn)) sheetGroups.set(sn, []);
        sheetGroups.get(sn).push(mr);
      }
      let updatedCount = 0;
      for (const [sheetName, group] of sheetGroups) {
        const ws = sheetName ? wb.getWorksheet(sheetName) : null;
        if (!ws) continue;
        const headerRow = findHeaderRowOnWorksheet(ws, LEDGER_REQUIRED_COLS, 10);
        if (headerRow <= 0) continue;
        const actualDateCol = findActualDateCol(ws, headerRow);
        if (!actualDateCol) continue;
        for (const mr of group) {
          const rowIdx = mr.ledgerRecord.rowIndex;
          if (rowIdx < 1 || rowIdx > Math.max(ws.rowCount, rowIdx) + 1000000) continue;
          const cell = ws.getCell(rowIdx, actualDateCol);
          const t = bankTime(mr);
          if (!t) continue;
          cell.value = localDateToExceljs(t);
          cell.numFmt = 'yyyy-mm-dd hh:mm:ss';
          updatedCount += 1;
        }
      }
      if (updatedCount > 0) {
        const buffer = await writeWorkbookBuffer(wb);
        out.updatedFiles.push({
          filePath,
          fileName: path.basename(filePath),
          count: updatedCount,
          buffer
        });
        out.totalUpdated += updatedCount;
      }
    } catch (e) {
      out.errors.push(`更新台账失败 [${path.basename(filePath)}]: ${e.message}`);
    }
  }
  return out;
}

/**
 * 标记银行对账单：在最后一列新增/复用「已自动匹配」列，已确认匹配的记录写「是」
 * @param {Array} results 匹配结果
 * @param {Map<string, Buffer>} originalFiles filePath → 原始对账单 buffer
 * @returns {{markedFiles: Array<{filePath, fileName, markedCount, buffer}>, totalMarked: number, errors: string[]}}
 */
async function markBankStatements(results, originalFiles) {
  const out = { markedFiles: [], totalMarked: 0, errors: [] };
  const markable = (results || []).filter((mr) => mr && mr.isConfirmed
    && ['matched', 'pending'].includes(mr.status)
    && mr.bankRecord && mr.bankRecord.filePath);
  if (!markable.length) return out;
  const byFile = new Map();
  for (const mr of markable) {
    const fp = mr.bankRecord.filePath;
    if (!byFile.has(fp)) byFile.set(fp, []);
    byFile.get(fp).push(mr);
  }
  for (const [filePath, list] of byFile) {
    const original = originalFiles.get(filePath);
    if (!original) {
      out.errors.push(`找不到对账单原文件，无法标记: ${path.basename(filePath)}`);
      continue;
    }
    try {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(original);
      const sheetGroups = new Map();
      for (const mr of list) {
        const sn = mr.bankRecord.sheetName || null;
        if (!sheetGroups.has(sn)) sheetGroups.set(sn, []);
        sheetGroups.get(sn).push(mr);
      }
      let markedCount = 0;
      for (const [sheetName, sub] of sheetGroups) {
        let targetWs = null;
        let headerRow = 0;
        if (sheetName !== null) {
          targetWs = wb.getWorksheet(sheetName);
          if (!targetWs) {
            out.errors.push(`Sheet 不存在，无法标记 [${sheetName}]: ${path.basename(filePath)}`);
            continue;
          }
          headerRow = findHeaderRowOnWorksheet(targetWs, BANK_REQUIRED_COLS, 10);
          if (!headerRow) {
            out.errors.push(`Sheet [${sheetName}] 中找不到银行对账单必需列: ${BANK_REQUIRED_COLS.join(', ')}`);
            continue;
          }
        } else {
          for (const ws of wb.worksheets) {
            const hr = findHeaderRowOnWorksheet(ws, BANK_REQUIRED_COLS, 10);
            if (hr > 0) { targetWs = ws; headerRow = hr; break; }
          }
          if (!targetWs) {
            out.errors.push(`找不到银行对账单必需列: ${BANK_REQUIRED_COLS.join(', ')}`);
            continue;
          }
        }
        const headerRowObj = targetWs.getRow(headerRow);
        // 追加列必须落到所有数据列之后（部分银行导出文件表头 13 列、数据却有额外列）
        const totalCols = Math.max(headerRowObj.cellCount, targetWs.columnCount || 0);
        let markCol = 0;
        let maxCol = 1;
        for (let c = 1; c <= totalCols; c++) {
          const v = headerRowObj.getCell(c).value;
          if (v !== null && v !== undefined && String(v).trim() !== '') {
            const text = String(v).trim();
            if (text === '已自动匹配' && !markCol) markCol = c;
            maxCol = Math.max(maxCol, c);
          }
        }
        if (!markCol) {
          // 所有数据列之后另起一列，避免覆盖无表头的额外数据列
          markCol = Math.max(maxCol, targetWs.columnCount || 0) + 1;
          targetWs.getCell(headerRow, markCol).value = '已自动匹配';
        }
        for (const mr of sub) {
          const rowIdx = mr.bankRecord.rowIndex;
          if (!Number.isInteger(rowIdx) || rowIdx < 1) continue;
          targetWs.getCell(rowIdx, markCol).value = '是';
          markedCount += 1;
        }
      }
      if (markedCount > 0) {
        const buffer = await writeWorkbookBuffer(wb);
        out.markedFiles.push({
          filePath,
          fileName: path.basename(filePath),
          markedCount,
          buffer
        });
        out.totalMarked += markedCount;
      }
    } catch (e) {
      out.errors.push(`标记银行对账单失败 [${path.basename(filePath)}]: ${e.message}`);
    }
  }
  return out;
}

module.exports = {
  getUpdateSummary,
  exportReportBuffer,
  updateLedgerFiles,
  markBankStatements,
  findHeaderRowOnWorksheet,
  findActualDateCol
};
