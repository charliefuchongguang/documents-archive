/**
 * 回款关联 Excel 读取（银行对账单 + 部门台账）
 * 移植自离线版 payment_match/core/excel_reader.py
 */
const {
  BANK_REQUIRED_COLS,
  LEDGER_REQUIRED_COLS,
  PAYMENT_BANK_COLUMNS,
  PAYMENT_LEDGER_COLUMNS
} = require('../config');
const { cleanAmount, parseDate, normalizeForMatch } = require('../shared/text');
const {
  readWorkbook,
  findHeaderRow,
  rowValues,
  sheetMaxRow,
  dataRowsWithMergedFill
} = require('../shared/excel');

const BANK_COL_VOUCHER_NO = PAYMENT_BANK_COLUMNS.voucher_no;
const BANK_COL_TRANSACTION_TIME = PAYMENT_BANK_COLUMNS.transaction_time;
const BANK_COL_DEBIT_CREDIT = PAYMENT_BANK_COLUMNS.debit_credit;
const BANK_COL_AMOUNT = PAYMENT_BANK_COLUMNS.amount;
const BANK_COL_COUNTERPARTY = PAYMENT_BANK_COLUMNS.counterparty;
const BANK_COL_ABSTRACT = PAYMENT_BANK_COLUMNS.abstract;
const BANK_COL_REMARKS = PAYMENT_BANK_COLUMNS.remarks;

const LEDGER_COL_CONTRACT_NAME = PAYMENT_LEDGER_COLUMNS.contract_name;
const LEDGER_COL_SUB_PROJECT_NAME = PAYMENT_LEDGER_COLUMNS.sub_project_name;
const LEDGER_COL_OWNER = PAYMENT_LEDGER_COLUMNS.owner;
const LEDGER_COL_FEE_AMOUNT = PAYMENT_LEDGER_COLUMNS.fee_amount;
const LEDGER_COL_EXPECTED_DATE = PAYMENT_LEDGER_COLUMNS.expected_date;
const LEDGER_COL_ACTUAL_DATE = PAYMENT_LEDGER_COLUMNS.actual_date;

function mapColumns(columns, requiredCols) {
  const mapping = {};
  const normDf = columns.map((col) => [col, normalizeForMatch(col)]);
  for (const req of requiredCols) {
    if (columns.includes(req)) {
      mapping[req] = req;
      continue;
    }
    const normReq = normalizeForMatch(req);
    for (const [col, normCol] of normDf) {
      if (normReq.includes(normCol) || normCol.includes(normReq)) {
        mapping[req] = col;
        break;
      }
    }
  }
  return mapping;
}

/**
 * 读取银行对账单（文件入口）：仅保留 借贷标志='贷' 且 转入金额>0 的记录
 * @param {Buffer} buffer
 * @param {string} filename 用于格式判断与错误信息
 * @param {string} filePath 写入记录的来源标识（任务存档相对路径或显示名）
 */
async function parseBankStatement(buffer, filename, filePath) {
  const sheets = await readWorkbook(buffer, filename);
  let target = null;
  let headerRow = 0;
  for (const sheet of sheets) {
    const hr = findHeaderRow(sheet, BANK_REQUIRED_COLS, 10);
    if (hr > 0) { target = sheet; headerRow = hr; break; }
  }
  if (!target) {
    throw new Error(`找不到银行对账单必需列: ${BANK_REQUIRED_COLS.join(', ')}，请确认文件格式正确`);
  }
  const headerRowValues = rowValues(target, headerRow);
  const headers = [];
  for (let i = 0; i < headerRowValues.length; i++) {
    const v = headerRowValues[i];
    headers.push(v !== null && v !== undefined ? String(v).trim() : `Col_${i}`);
  }
  const records = [];
  const maxRow = sheetMaxRow(target);
  for (let rowIdx = headerRow + 1; rowIdx <= maxRow; rowIdx++) {
    const vals = rowValues(target, rowIdx);
    const rowDict = {};
    headers.forEach((h, i) => { rowDict[h] = vals[i] === undefined ? null : vals[i]; });
    const debitCredit = rowDict[BANK_COL_DEBIT_CREDIT];
    if (debitCredit !== '贷') continue;
    const amount = cleanAmount(rowDict[BANK_COL_AMOUNT]);
    if (amount === null || amount <= 0) continue;
    const transactionTime = parseDate(rowDict[BANK_COL_TRANSACTION_TIME]);
    records.push({
      rowIndex: rowIdx,
      filePath,
      fileName: filename,
      voucherNo: String(rowDict[BANK_COL_VOUCHER_NO] || ''),
      transactionTime,
      debitCredit: '贷',
      amount,
      counterparty: String(rowDict[BANK_COL_COUNTERPARTY] || ''),
      abstract: rowDict[BANK_COL_ABSTRACT] ? String(rowDict[BANK_COL_ABSTRACT]) : null,
      remarks: rowDict[BANK_COL_REMARKS] ? String(rowDict[BANK_COL_REMARKS]) : null,
      sheetName: null
    });
  }
  return records;
}

/** 读取部门台账：遍历所有 sheet，识别包含必需列的 sheet，合并单元格前向填充，跳过已有到账时间的记录 */
async function parseLedger(buffer, filename, filePath) {
  const sheets = await readWorkbook(buffer, filename);
  const allRecords = [];
  for (const sheet of sheets) {
    const headerRow = findHeaderRow(sheet, LEDGER_REQUIRED_COLS, 10);
    if (headerRow === 0) continue;

    const { rows, colCount } = dataRowsWithMergedFill(sheet, headerRow);
    // 表头：去重命名（与 excel_reader._read_sheet_with_merged_fill 一致）
    const headerVals = rowValues(sheet, headerRow);
    const headers = [];
    const seen = {};
    for (let i = 0; i < Math.max(colCount, headerVals.length); i++) {
      const v = headerVals[i];
      const s = v !== null && v !== undefined ? String(v).trim() : `Col_${i}`;
      if (Object.prototype.hasOwnProperty.call(seen, s)) {
        seen[s] += 1;
        headers.push(`${s}_${seen[s]}`);
      } else {
        seen[s] = 1;
        headers.push(s);
      }
    }

    const allLedgerCols = [
      ...LEDGER_REQUIRED_COLS,
      LEDGER_COL_CONTRACT_NAME,
      LEDGER_COL_SUB_PROJECT_NAME,
      LEDGER_COL_EXPECTED_DATE,
      LEDGER_COL_ACTUAL_DATE
    ];
    const colMap = mapColumns(headers, allLedgerCols);

    // 非标准合并（视觉合并）关键列前向填充
    const ffillStandardCols = [
      LEDGER_COL_CONTRACT_NAME,
      LEDGER_COL_SUB_PROJECT_NAME,
      '签订合同时间',
      LEDGER_COL_EXPECTED_DATE,
      '项目完成情况',
      '合同备案时间',
      '合同备案人'
    ];
    for (const stdCol of ffillStandardCols) {
      const actualCol = colMap[stdCol];
      if (!actualCol) continue;
      const idx = headers.indexOf(actualCol);
      if (idx < 0) continue;
      let last = null;
      for (const r of rows) {
        if (r[idx] === null || r[idx] === undefined) {
          if (last !== null && last !== undefined) r[idx] = last;
        } else {
          last = r[idx];
        }
      }
    }

    for (const col of LEDGER_REQUIRED_COLS) {
      if (!colMap[col]) throw new Error(`找不到必需列: ${col}`);
    }
    const colIndex = (cn) => {
      const actual = colMap[cn];
      return actual ? headers.indexOf(actual) : -1;
    };
    const idxContract = colIndex(LEDGER_COL_CONTRACT_NAME);
    const idxSub = colIndex(LEDGER_COL_SUB_PROJECT_NAME);
    const idxOwner = colIndex(LEDGER_COL_OWNER);
    const idxFee = colIndex(LEDGER_COL_FEE_AMOUNT);
    const idxExpected = colIndex(LEDGER_COL_EXPECTED_DATE);
    const idxActual = colIndex(LEDGER_COL_ACTUAL_DATE);

    const safeStr = (val) => {
      if (val === null || val === undefined) return null;
      const s = String(val).trim();
      return s || null;
    };

    rows.forEach((row, dfIdx) => {
      const excelRow = headerRow + 1 + dfIdx;

      // 跳过已有到账时间的记录
      const actualDateVal = idxActual >= 0 ? row[idxActual] : null;
      if (actualDateVal !== null && actualDateVal !== undefined && String(actualDateVal).trim() !== '') {
        return;
      }

      // 咨询费金额与类型
      const feeVal = idxFee >= 0 ? row[idxFee] : null;
      let feeType = 'fixed';
      let feeAmount = null;
      if (typeof feeVal === 'string') {
        const feeStr = feeVal.trim();
        if (feeStr.includes('费率')) feeType = 'rate';
        else feeAmount = cleanAmount(feeVal);
      } else if (feeVal !== null && feeVal !== undefined) {
        feeAmount = cleanAmount(feeVal);
      }

      const expectedDate = idxExpected >= 0 ? parseDate(row[idxExpected]) : null;
      const ownerVal = idxOwner >= 0 ? row[idxOwner] : null;
      const owner = ownerVal !== null && ownerVal !== undefined ? String(ownerVal).trim() : null;

      allRecords.push({
        rowIndex: excelRow,
        filePath,
        fileName: filename,
        contractName: idxContract >= 0 ? safeStr(row[idxContract]) : null,
        subProjectName: idxSub >= 0 ? safeStr(row[idxSub]) : null,
        owner,
        feeAmount,
        feeType,
        expectedDate,
        actualDate: null,
        sheetName: sheet.name
      });
    });
  }
  return allRecords;
}

module.exports = { parseBankStatement, parseLedger, mapColumns };
