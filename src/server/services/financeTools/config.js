/**
 * 财务工具箱（出纳工具）配置常量
 * 移植自离线版「财务工具箱」config.py，阈值与列名保持一致以保证行为等价
 */
const path = require('path');

const UPLOAD_ROOT = path.join(__dirname, '..', '..', 'uploads', 'finance-tools');
const STATEMENT_ARCHIVE_DIR = path.join(UPLOAD_ROOT, 'statements', 'archive');
const TASK_FILES_DIR = path.join(UPLOAD_ROOT, 'tasks');

// ============ 回款关联（payment_match） ============
const PAYMENT_NAME_SIMILARITY_HIGH = 85;
const PAYMENT_NAME_SIMILARITY_LOW = 60;
const PAYMENT_AMOUNT_TOLERANCE = 0.01;
const PAYMENT_AMOUNT_DIFF_THRESHOLD = 1000;

const PAYMENT_BANK_COLUMNS = {
  voucher_no: '凭证号',
  transaction_time: '交易时间',
  debit_credit: '借贷标志',
  amount: '转入金额',
  counterparty: '对方单位',
  abstract: '摘要',
  remarks: '附言'
};

const PAYMENT_LEDGER_COLUMNS = {
  contract_name: '合同名称',
  sub_project_name: '子项目名称',
  owner: '中标单位',
  fee_amount: '咨询费金额',
  expected_date: '约定收款时间',
  actual_date: '咨询费到账时间'
};

const BANK_REQUIRED_COLS = ['交易时间', '借贷标志', '转入金额', '对方单位'];
const LEDGER_REQUIRED_COLS = ['中标单位', '咨询费金额'];

// ============ 银行回单核对（bank_reconcile） ============
const RECONCILE_MIN_SCORE = 60;

// ============ 对账单中心（statement_center） ============
const UNPARSED_KEY = 'UNPARSED';
const STATEMENT_COLUMNS = {
  voucher_no: '凭证号',
  counterparty_acct: '对方账号',
  transaction_time: '交易时间',
  debit_credit: '借贷标志',
  amount_out: '转出金额',
  amount_in: '转入金额',
  counterparty: '对方单位',
  counterparty_bank_no: '对方行号',
  purpose: '用途',
  abstract: '摘要',
  remarks: '附言',
  counterparty_bank_name: '对方行名',
  balance: '余额'
};
const STATEMENT_REQUIRED_COLS = ['交易时间', '借贷标志', '转出金额', '转入金额'];

// ============ 保证金查询（deposit_query） ============
const DEPOSIT_TENDERER = '北京中交';
const DEPOSIT_AMOUNT_TOLERANCE = 0.01;
const DEPOSIT_ASSIGN_THRESHOLD = 80;
const DEPOSIT_MIN_DATA_ROWS = 19;
const DEPOSIT_LEAD_MARGIN = 5;

module.exports = {
  UPLOAD_ROOT,
  STATEMENT_ARCHIVE_DIR,
  TASK_FILES_DIR,
  PAYMENT_NAME_SIMILARITY_HIGH,
  PAYMENT_NAME_SIMILARITY_LOW,
  PAYMENT_AMOUNT_TOLERANCE,
  PAYMENT_AMOUNT_DIFF_THRESHOLD,
  PAYMENT_BANK_COLUMNS,
  PAYMENT_LEDGER_COLUMNS,
  BANK_REQUIRED_COLS,
  LEDGER_REQUIRED_COLS,
  RECONCILE_MIN_SCORE,
  UNPARSED_KEY,
  STATEMENT_COLUMNS,
  STATEMENT_REQUIRED_COLS,
  DEPOSIT_TENDERER,
  DEPOSIT_AMOUNT_TOLERANCE,
  DEPOSIT_ASSIGN_THRESHOLD,
  DEPOSIT_MIN_DATA_ROWS,
  DEPOSIT_LEAD_MARGIN
};
