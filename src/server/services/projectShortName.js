/**
 * 归档项目简称生成
 * - 优先调用百炼 AI 生成 22 字以内的简称
 * - AI 不可用 / 返回不合法时按本地规则兜底
 * - 可传入 isTaken 回调避开已有项目全称/简称
 */
const bailian = require('./bailian');
const { PROVINCES } = require('../utils/provinces');

const MAX_SHORT_NAME_LEN = 22;

function charLen(value) {
  return Array.from(String(value == null ? '' : value)).length;
}

function sliceChars(value, maxLen) {
  return Array.from(String(value == null ? '' : value)).slice(0, Math.max(0, maxLen)).join('');
}

/** 规范化全称：去首尾空白、压缩连续空白 */
function normalizeProjectName(raw) {
  return String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ');
}

/** 规范化简称：去换行、引号/书名号包裹、压缩空白 */
function normalizeShortName(raw) {
  let s = String(raw == null ? '' : raw)
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  let prev;
  do {
    prev = s;
    s = s.replace(/^["'“”‘’《》「」【】]+|["'“”‘’《》「」【】]+$/g, '').trim();
  } while (s !== prev);
  return s;
}

/** 去掉括号内的补充说明 */
function stripParentheses(text) {
  let prev;
  let cur = String(text || '');
  do {
    prev = cur;
    cur = cur.replace(/[（(][^（）()]*[）)]/g, '');
  } while (cur !== prev);
  return cur;
}

/**
 * 本地规则生成简称（始终返回不超过 22 字的非空字符串）
 * @param {string} name
 * @returns {string}
 */
function generateRuleShortName(name) {
  const full = normalizeProjectName(name);
  if (!full) return '';
  if (charLen(full) <= MAX_SHORT_NAME_LEN) return full;

  let t = stripParentheses(full).replace(/\s+/g, '');
  if (!t) t = full.replace(/\s+/g, '');

  // 去掉开头的省级行政区
  const provinces = PROVINCES.slice().sort((a, b) => b.length - a.length);
  for (const p of provinces) {
    if (t.startsWith(p) && charLen(t) > charLen(p)) {
      t = t.slice(p.length);
      break;
    }
  }
  // 去掉开头的道路等级前缀（省道/国道等）
  if (charLen(t) > MAX_SHORT_NAME_LEN) {
    const roadMatch = t.match(/^(国道|省道|县道|乡道|高速公路)/);
    if (roadMatch && charLen(t) > charLen(roadMatch[0])) {
      t = t.slice(roadMatch[0].length);
    }
  }
  // 去掉开头的市级行政区
  if (charLen(t) > MAX_SHORT_NAME_LEN) {
    const cityMatch = t.match(/^[\u4e00-\u9fa5]{2,4}市/);
    if (cityMatch && charLen(t) > charLen(cityMatch[0])) {
      t = t.slice(cityMatch[0].length);
    }
  }
  t = t.replace(/^[、，,\-—·\s]+/g, '').replace(/[、，,\-—·\s]+$/g, '');
  if (!t) t = full.replace(/\s+/g, '');
  if (charLen(t) > MAX_SHORT_NAME_LEN) {
    // 尽量保留后半段（工程名 + 招标/服务类型）
    t = Array.from(t).slice(-MAX_SHORT_NAME_LEN).join('');
  }
  const normalized = normalizeShortName(t);
  return normalized || sliceChars(full.replace(/\s+/g, ''), MAX_SHORT_NAME_LEN);
}

/**
 * 若候选简称已被占用，截断并追加数字后缀直到不冲突
 * @param {string} candidate
 * @param {(value: string) => boolean} [isTaken]
 * @returns {string}
 */
function makeUniqueShortName(candidate, isTaken) {
  const base = normalizeShortName(candidate);
  if (!base) return '';
  if (typeof isTaken !== 'function' || !isTaken(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const suffix = String(i);
    const stemMax = Math.max(1, MAX_SHORT_NAME_LEN - suffix.length);
    const stem = sliceChars(base, stemMax).replace(/\d+$/, '');
    const next = normalizeShortName(`${stem}${suffix}`);
    if (next && charLen(next) <= MAX_SHORT_NAME_LEN && !isTaken(next)) return next;
  }
  return sliceChars(base, MAX_SHORT_NAME_LEN);
}

function buildPrompt(fullName) {
  return `你是工程招投标档案命名助手。请为下面的归档项目全称生成一个简洁、易识别的中文简称。

要求：
1. 简称不超过 ${MAX_SHORT_NAME_LEN} 个字（按字符数计算，包括字母和数字）。
2. 保留项目名称中最有区分度的信息（如线路/工程名、标段、服务类型“施工监理招标”等），去掉省份/城市前缀、括号说明和冗余修饰。
3. 不要包含引号、书名号或解释文字。
4. 只返回 JSON：{"shortName":"简称"}

项目全称：${fullName}`;
}

/**
 * 生成推荐简称（AI 优先，规则兜底）
 * @param {string} name
 * @param {{ isTaken?: (candidate: string) => boolean }} [options]
 * @returns {Promise<{ shortName: string, source: 'ai'|'rule'|'shared' }>}
 */
async function suggestShortName(name, options = {}) {
  const full = normalizeProjectName(name);
  if (!full) return { shortName: '', source: 'rule' };
  if (charLen(full) <= MAX_SHORT_NAME_LEN) {
    return { shortName: full, source: 'shared' };
  }

  const isTaken = typeof options.isTaken === 'function' ? options.isTaken : null;
  let candidate = '';
  let source = 'rule';

  try {
    const result = await bailian.callModel(buildPrompt(full), {
      jsonMode: true,
      maxTokens: 120,
      temperature: 0.2,
      timeout: 15000
    });
    const raw = result && typeof result === 'object'
      ? (result.shortName || result.short_name || result.abbr || '')
      : '';
    const cleaned = normalizeShortName(raw);
    if (cleaned && charLen(cleaned) <= MAX_SHORT_NAME_LEN) {
      candidate = cleaned;
      source = 'ai';
    }
  } catch (e) {
    // AI 调用失败 / 超时 / 返回异常时走本地规则兜底
    candidate = '';
  }

  if (!candidate) {
    candidate = generateRuleShortName(full);
    source = 'rule';
  }

  let shortName = makeUniqueShortName(candidate, isTaken);
  if (!shortName) {
    shortName = makeUniqueShortName(generateRuleShortName(full), isTaken);
    source = 'rule';
  }
  return { shortName, source };
}

/** 校验简称：非空且不超过 22 字 */
function isValidShortName(value) {
  const s = normalizeShortName(value);
  return !!s && charLen(s) <= MAX_SHORT_NAME_LEN;
}

module.exports = {
  MAX_SHORT_NAME_LEN,
  charLen,
  sliceChars,
  normalizeProjectName,
  normalizeShortName,
  generateRuleShortName,
  makeUniqueShortName,
  suggestShortName,
  isValidShortName
};
