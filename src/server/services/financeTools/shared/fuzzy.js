/**
 * 字符串模糊匹配（对齐 rapidfuzz.fuzz 的 ratio / partial_ratio / token_set_ratio 语义，0-100）
 * rapidfuzz 的 ratio 为 Indel 归一化相似度：100 * 2*LCS / (len(a)+len(b))
 */

/** 最长公共子序列长度（滚动数组） */
function lcsLength(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return 0;
  let prev = new Uint16Array(m + 1);
  let cur = new Uint16Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (a.charCodeAt(i - 1) === b.charCodeAt(j - 1)) {
        cur[j] = prev[j - 1] + 1;
      } else {
        cur[j] = cur[j - 1] > prev[j] ? cur[j - 1] : prev[j];
      }
    }
    const tmp = prev; prev = cur; cur = tmp;
    cur.fill(0);
  }
  return prev[m];
}

/** fuzz.ratio：0-100 */
function ratio(a, b) {
  const s1 = String(a === null || a === undefined ? '' : a);
  const s2 = String(b === null || b === undefined ? '' : b);
  if (!s1 && !s2) return 100;
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 100;
  const lcs = lcsLength(s1, s2);
  return (200 * lcs) / (s1.length + s2.length);
}

/** fuzz.partial_ratio：较短串与较长串等长子串的最佳 ratio */
function partialRatio(a, b) {
  const s1 = String(a === null || a === undefined ? '' : a);
  const s2 = String(b === null || b === undefined ? '' : b);
  if (!s1 || !s2) return 0;
  let short = s1;
  let long = s2;
  if (short.length > long.length) { short = s2; long = s1; }
  if (short === long) return 100;
  if (long.includes(short)) return 100;
  let best = 0;
  for (let i = 0; i + short.length <= long.length; i++) {
    const sub = long.slice(i, i + short.length);
    // 上界剪枝：LCS <= short.length，窗口与短串完全一致时直接满分
    const score = (200 * lcsLength(short, sub)) / (short.length + sub.length);
    if (score > best) best = score;
    if (best === 100) break;
  }
  return best;
}

/** rapidfuzz 默认预处理：非字母数字转空格、转小写 */
function defaultProcess(s) {
  return String(s === null || s === undefined ? '' : s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function sortedTokensJoin(tokens) {
  return tokens.slice().sort().join(' ');
}

/**
 * fuzz.token_set_ratio（简化对齐 fuzzywuzzy / rapidfuzz 经典实现）
 * 取 4 组比较的最大值：sect vs t0 / sect vs t1 / t0 vs t1 / sect vs (t0|t1)
 */
function tokenSetRatio(a, b) {
  const ta = defaultProcess(a);
  const tb = defaultProcess(b);
  if (!ta && !tb) return 100;
  if (!ta || !tb) return 0;
  const setA = new Set(ta.split(/\s+/).filter(Boolean));
  const setB = new Set(tb.split(/\s+/).filter(Boolean));
  const sect = [];
  const diffA = [];
  const diffB = [];
  for (const t of setA) {
    if (setB.has(t)) sect.push(t); else diffA.push(t);
  }
  for (const t of setB) {
    if (!setA.has(t)) diffB.push(t);
  }
  const sSect = sortedTokensJoin(sect);
  const sA = sortedTokensJoin([...sect, ...diffA]);
  const sB = sortedTokensJoin([...sect, ...diffB]);
  const sAll = sortedTokensJoin([...sect, ...diffA, ...diffB]);
  return Math.max(
    ratio(sSect, sA),
    ratio(sSect, sB),
    ratio(sA, sB),
    ratio(sSect, sAll)
  );
}

module.exports = { ratio, partialRatio, tokenSetRatio, lcsLength };
