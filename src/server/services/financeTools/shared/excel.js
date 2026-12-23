/**
 * Excel 读取（xlsx 用 exceljs，xls 用 SheetJS）与公共表格工具
 * 统一输出：{ name, rows: [[cell...]], merges: [{minRow,minCol,maxRow,maxCol}] }（行列均 1-based）
 * 说明：exceljs 把 Excel 日期序列号按 UTC 时刻返回，这里统一还原为「墙上时间」的本地 Date
 */
const ExcelJS = require('exceljs');

let XLSX = null;
try {
  XLSX = require('xlsx');
} catch (e) {
  XLSX = null;
}

function isXlsFile(filename) {
  return /\.xls$/i.test(String(filename || ''));
}

function isSupportedExcel(filename) {
  return /\.(xlsx|xlsm|xls)$/i.test(String(filename || ''));
}

function colIndexFromLetters(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

/** 'A1:B3' -> {minRow,minCol,maxRow,maxCol} */
function parseA1Range(range) {
  const m = String(range).match(/^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!m) return null;
  const c1 = colIndexFromLetters(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? colIndexFromLetters(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  return {
    minRow: Math.min(r1, r2),
    minCol: Math.min(c1, c2),
    maxRow: Math.max(r1, r2),
    maxCol: Math.max(c1, c2)
  };
}

/** exceljs 日期（UTC 承载墙上时间）→ 本地 Date */
function exceljsDateToLocal(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return d;
  return new Date(
    d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(),
    d.getUTCMilliseconds()
  );
}

/** 本地 Date → exceljs 写入用 Date（把本地墙上时间塞进 UTC 字段） */
function localDateToExceljs(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return d;
  return new Date(Date.UTC(
    d.getFullYear(), d.getMonth(), d.getDate(),
    d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()
  ));
}

function normalizeExceljsValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const local = exceljsDateToLocal(value);
    // 纯日期（UTC 零点）写回时保留为本地零点；带时间保持原样
    return local;
  }
  if (typeof value === 'object') {
    if (value.richText) return value.richText.map((t) => t.text || '').join('');
    if ('result' in value) return normalizeExceljsValue(value.result);
    if ('text' in value && value.text !== undefined) return normalizeExceljsValue(value.text);
    if (value.error) return null;
  }
  return value;
}

async function readXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheets = [];
  wb.eachSheet((ws) => {
    const rowCount = ws.rowCount || 0;
    const colCount = ws.columnCount || 0;
    const rows = [];
    for (let r = 1; r <= rowCount; r++) {
      const row = ws.getRow(r);
      const arr = new Array(colCount).fill(null);
      for (let c = 1; c <= colCount; c++) {
        const cell = row.getCell(c);
        arr[c - 1] = normalizeExceljsValue(cell.value);
      }
      rows.push(arr);
    }
    const merges = [];
    const mergeList = (ws.model && ws.model.merges) || [];
    for (const rg of mergeList) {
      const parsed = parseA1Range(rg);
      if (parsed) merges.push(parsed);
    }
    sheets.push({ name: ws.name, rows, merges });
  });
  return sheets;
}

function readXls(buffer) {
  if (!XLSX) throw new Error('读取 .xls 需要 xlsx 依赖，请先安装');
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false, cellNF: true, cellStyles: false });
  const sheets = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true });
    // 统一为矩形：补齐列数
    let maxCols = 0;
    for (const r of rows) if (r.length > maxCols) maxCols = r.length;
    const grid = rows.map((r) => {
      const arr = new Array(maxCols).fill(null);
      for (let i = 0; i < r.length; i++) {
        arr[i] = r[i] === undefined ? null : r[i];
      }
      return arr;
    });
    const merges = (ws['!merges'] || []).map((m) => ({
      minRow: m.s.r + 1,
      minCol: m.s.c + 1,
      maxRow: m.e.r + 1,
      maxCol: m.e.c + 1
    }));
    sheets.push({ name, rows: grid, merges });
  }
  return sheets;
}

/**
 * 读取工作簿
 * @param {Buffer} buffer
 * @param {string} filename
 * @returns {Promise<Array<{name:string, rows:any[][], merges:any[]}>>}
 */
async function readWorkbook(buffer, filename) {
  if (!isSupportedExcel(filename)) {
    throw new Error(`文件格式错误，仅支持 .xlsx / .xls 格式: ${filename}`);
  }
  if (isXlsFile(filename)) {
    return readXls(buffer);
  }
  try {
    return await readXlsx(buffer);
  } catch (e) {
    // 某些 .xlsx 实为 xls 或 exceljs 无法解析时，尝试 SheetJS 兜底
    if (XLSX) {
      try {
        return readXls(buffer);
      } catch {
        /* 保持原始错误 */
      }
    }
    throw new Error(`文件读取失败: ${e.message}`);
  }
}

function sheetMaxRow(sheet) {
  return sheet && sheet.rows ? sheet.rows.length : 0;
}

/** 取单元格值（1-based 行列） */
function cellValue(sheet, row, col) {
  if (!sheet || row < 1 || col < 1) return null;
  const r = sheet.rows[row - 1];
  if (!r || col > r.length) return null;
  return r[col - 1] === undefined ? null : r[col - 1];
}

/** 取整行值数组（1-based 行号） */
function rowValues(sheet, row) {
  const r = sheet.rows[row - 1];
  return r ? r.slice() : [];
}

/** 取表头文本数组（trim 后字符串；空单元格 ''），对齐 openpyxl [cell.value for cell in ws[row]] */
function headerTexts(sheet, row) {
  return rowValues(sheet, row).map((v) => (v === null || v === undefined ? '' : String(v).trim()));
}

/**
 * 在 sheet 前 maxRows 行内查找同时包含 requiredCols 的表头行号（1-based），找不到返回 0
 */
function findHeaderRow(sheet, requiredCols, maxRows = 10) {
  const limit = Math.min(maxRows, sheetMaxRow(sheet));
  for (let rowIdx = 1; rowIdx <= limit; rowIdx++) {
    const texts = headerTexts(sheet, rowIdx);
    if (requiredCols.every((col) => texts.includes(col))) return rowIdx;
  }
  return 0;
}

/**
 * 返回处理合并单元格前向填充后的数据行（表头行之后），每行按表头列数对齐
 * 对齐 excel_reader._read_sheet_with_merged_fill：合并区域取左上角值向下填满
 */
function dataRowsWithMergedFill(sheet, headerRow) {
  const colCount = Math.max(
    ...sheet.rows.slice(headerRow - 1).map((r) => r.length),
    1
  );
  // 仅取表头行之后的数据（深拷贝一行）
  const rows = [];
  for (let r = headerRow + 1; r <= sheetMaxRow(sheet); r++) {
    const src = sheet.rows[r - 1] || [];
    const arr = new Array(colCount).fill(null);
    for (let c = 0; c < colCount; c++) arr[c] = c < src.length ? src[c] : null;
    rows.push(arr);
  }
  for (const m of sheet.merges || []) {
    if (m.maxRow < headerRow + 1) continue;
    const minRow = Math.max(m.minRow, headerRow + 1);
    const startIdx = minRow - headerRow - 1;
    const endIdx = Math.min(m.maxRow - headerRow, rows.length);
    if (startIdx < 0 || startIdx >= rows.length) continue;
    for (let c = m.minCol - 1; c <= m.maxCol - 1; c++) {
      if (c >= colCount) break;
      const fill = rows[startIdx][c];
      if (fill === null || fill === undefined) continue;
      for (let i = startIdx; i < endIdx; i++) rows[i][c] = fill;
    }
  }
  return { rows, colCount };
}

/** 使用 SheetJS 全量读出一维对象模型（备用） */
async function writeWorkbookBuffer(wb) {
  const data = await wb.xlsx.writeBuffer();
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

module.exports = {
  XLSX,
  isXlsFile,
  isSupportedExcel,
  readWorkbook,
  sheetMaxRow,
  cellValue,
  rowValues,
  headerTexts,
  findHeaderRow,
  dataRowsWithMergedFill,
  exceljsDateToLocal,
  localDateToExceljs,
  writeWorkbookBuffer,
  colIndexFromLetters,
  parseA1Range
};
