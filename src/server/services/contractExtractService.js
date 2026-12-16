/**
 * 合同台账 AI 提取：从合同文档提取基础信息 + 回款条款
 * 用途：合同台账上传合同后回填表单；与项目归档侧提取互相独立
 */
const deepseekService = require('./deepseek');

const MAX_CONTENT_CHARS = 60000;

function buildPrompt(content) {
  return `你是专业的咨询服务/招标代理合同信息提取助手。请从以下合同文档的 Markdown 内容中提取指定字段，并以严格的 JSON 格式返回。

需要提取的字段：
- contractName: 合同名称（合同封面全称）
- contractAmount: 合同金额（合同价款/咨询服务费/代理服务费合计），返回纯数字（万元）；文档为「元」时除以10000；未找到返回 null
- entrustDate: 合同签订日期（取落款最晚的签订日期），返回 YYYY-MM-DD 格式；未找到返回 null
- projectName: 合同对应的项目名称（未找到返回 null）
- partyA: 甲方名称
- partyB: 乙方名称
- partyC: 丙方名称（如有，否则 null）
- projectManager: 合同载明的项目负责人姓名；未载明返回 null
- techManager: 合同载明的技术负责人姓名；未载明返回 null
- otherMembers: 合同载明的其他参与人员姓名（多人用顿号、逗号分隔）；未载明返回 null
- feePayer: 向谁收费，必须从 ["招标人","中标人","其他"] 中选择；未载明返回 null
- feeRate: 费率/打折（如「中标额×0.80%」「按国家标准下浮20%」），保留原文；未找到返回 null
- isEstimated: 是否为估算金额（框架协议/未明确金额而按估算填报时返回「是」，否则返回「否」）
- paymentRatio1/2/3: 第1/2/3期付款比例（只返回数字，如 30 表示 30%）；没有该期返回 null
- paymentAmount1/2/3: 第1/2/3期付款金额（万元，纯数字）；没有该期返回 null
- paymentNote1/2/3: 第1/2/3期付款条件/说明（如「合同签订后」「提交成果后」「中标通知书发出后」）；没有返回 null

规则：
1. 如果某个字段在文档中未找到，返回 null
2. 金额统一返回纯数字（万元），不要带单位；日期返回 YYYY-MM-DD
3. 付款条款按合同「支付方式/付款方式/结算」条款拆分为最多 3 期；未分期的可填第 1 期
4. 只返回 JSON，不要任何解释文字

请只返回 JSON，格式如下：
{"contractName":"...","contractAmount":null,"entrustDate":null,"projectName":null,"partyA":null,"partyB":null,"partyC":null,"projectManager":null,"techManager":null,"otherMembers":null,"feePayer":null,"feeRate":null,"isEstimated":"否","paymentRatio1":null,"paymentAmount1":null,"paymentNote1":null,"paymentRatio2":null,"paymentAmount2":null,"paymentNote2":null,"paymentRatio3":null,"paymentAmount3":null,"paymentNote3":null}

文档内容：
${content}`;
}

const ALLOWED_FIELDS = [
  'contractName', 'contractAmount', 'entrustDate', 'projectName',
  'partyA', 'partyB', 'partyC', 'projectManager', 'techManager', 'otherMembers',
  'feePayer', 'feeRate', 'isEstimated',
  'paymentRatio1', 'paymentAmount1', 'paymentNote1',
  'paymentRatio2', 'paymentAmount2', 'paymentNote2',
  'paymentRatio3', 'paymentAmount3', 'paymentNote3'
];

const NUMERIC_FIELDS = ['contractAmount', 'paymentRatio1', 'paymentAmount1', 'paymentRatio2', 'paymentAmount2', 'paymentRatio3', 'paymentAmount3'];

function normalizeResult(raw) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const key of ALLOWED_FIELDS) {
    let v = src[key];
    if (v === undefined) v = null;
    if (typeof v === 'string') v = v.trim();
    if (v === '' || v === 'null' || v === '无') v = null;
    if (v !== null && NUMERIC_FIELDS.includes(key)) {
      const n = Number(String(v).replace(/,/g, '').replace(/万元|万|%|元/g, '').trim());
      v = Number.isFinite(n) ? n : null;
    }
    if (key === 'isEstimated' && v !== null) {
      v = ['是', 'true', '1', 'yes'].includes(String(v).toLowerCase()) ? '是' : '否';
    }
    out[key] = v;
  }
  return out;
}

async function extractFromMarkdown(markdown) {
  const content = String(markdown || '').slice(0, MAX_CONTENT_CHARS);
  if (!content.trim()) throw new Error('合同文档解析内容为空，无法提取');
  const raw = await deepseekService.callDeepSeek(buildPrompt(content), { jsonMode: true });
  return normalizeResult(raw);
}

module.exports = { extractFromMarkdown, normalizeResult };
