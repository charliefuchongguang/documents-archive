/**
 * 对账单记录适配器：转换为下游模块所需形态
 * 移植自离线版 statement_center/core/adapters.py
 */
const { DEPOSIT_AMOUNT_TOLERANCE } = require('../config');

/**
 * 供回款关联（payment_match）使用的银行记录
 * 仅保留 借贷标志=贷 且 转入金额>0 的记录
 */
function toBankRecords(records) {
  const result = [];
  for (const r of records) {
    if (r.debitCredit !== '贷') continue;
    if (r.amountIn === null || r.amountIn === undefined || r.amountIn <= 0) continue;
    result.push({
      rowIndex: r.sourceRow,
      filePath: r.sourceFile,
      voucherNo: r.voucherNo || '',
      transactionTime: r.transactionTime,
      debitCredit: r.debitCredit,
      amount: r.amountIn,
      counterparty: r.counterparty || '',
      abstract: r.abstract || null,
      remarks: r.remarks || null,
      sheetName: r.sourceSheet || null
    });
  }
  return result;
}

/**
 * 供银行回单核对（bank_reconcile）使用的标准化银行行
 * 对齐 reconciliation.py _preprocess_bank_data：
 * 交易时间/借贷标志/转出金额/转入金额/摘要/附言/对方单位；
 * 借贷方向：银行"借"→"贷"，否则"借"（与用友方向口径对齐）；金额：借取转出金额，否则取转入金额
 */
function toReconcileBankRows(records) {
  const rows = [];
  for (const r of records) {
    if (r.amountOut === null && r.amountIn === null) continue;
    const direction = r.debitCredit === '借' ? '贷' : '借';
    const amount = r.debitCredit === '借'
      ? (r.amountOut === null ? r.amountIn : r.amountOut)
      : (r.amountIn === null ? r.amountOut : r.amountIn);
    rows.push({
      transactionTime: r.transactionTime,
      direction,
      amount,
      debitCredit: r.debitCredit || '',
      abstract: r.abstract || '',
      remarks: r.remarks || '',
      summaryMerged: `${r.abstract || ''} ${r.remarks || ''}`,
      counterparty: r.counterparty || ''
    });
  }
  return rows;
}

/** 供保证金查询使用：可按保证金金额预筛 */
function toDepositRecords(records, depositAmount) {
  if (depositAmount === null || depositAmount === undefined) return records.slice();
  return records.filter((r) => r.debitCredit === '贷'
    && r.amountIn !== null && r.amountIn !== undefined
    && Math.abs(r.amountIn - depositAmount) <= DEPOSIT_AMOUNT_TOLERANCE + 1e-9);
}

module.exports = { toBankRecords, toReconcileBankRows, toDepositRecords };
