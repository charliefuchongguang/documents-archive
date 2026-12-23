/**
 * 通用文本 / 金额 / 日期处理（移植自离线版 clean_amount / parse_date / normalize_for_match）
 * 约定：日期在内存中统一用本地时区的 Date 表示，落库用不带时区的 'YYYY-MM-DDTHH:mm:ss'
 */

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 清洗金额字段：去除千分位逗号、空格、货币符号，转为 float。
 * 支持公式字符串的简单求和（如 '=36065+27442'）。
 */
function cleanAmount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    if (s.startsWith('=') && s.includes('+')) {
      try {
        const parts = s.slice(1).split('+');
        let total = 0;
        for (const p of parts) {
          const n = Number(p.trim());
          if (!Number.isFinite(n)) throw new Error('bad');
          total += n;
        }
        return total;
      } catch {
        /* fallthrough */
      }
    }
    let cleaned = s.replace(/,/g, '').replace(/，/g, '');
    cleaned = cleaned.replace(/[¥￥$]/g, '').trim();
    if (cleaned === '' || cleaned === '-') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Excel 序列号转本地时间 Date（基准 1899-12-30），四舍五入到秒 */
function excelSerialToDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n)) return null;
  const base = Date.UTC(1899, 11, 30, 0, 0, 0);
  const totalSec = Math.round(n * 86400);
  const d = new Date(base + totalSec * 1000);
  return new Date(
    d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()
  );
}

function validDate(y, mo, d, h = 0, mi = 0, s = 0) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (h > 23 || mi > 59 || s > 59) return null;
  const dt = new Date(y, mo - 1, d, h, mi, s);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

/**
 * 多格式日期解析：Date 对象、Excel 序列号、数字时间戳、字符串
 * 支持 2025-4-18 / 2025/4/18 / 2025.4.18 / 2025年4月18日 / 2026-05-06 14:30:05 等
 */
function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (value > 30000) return excelSerialToDate(Math.trunc(value) === value ? value : value);
    const ms = value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value !== 'string') return null;
  let s = value.trim();
  if (!s) return null;
  s = s.replace(/：/g, ':').replace(/\u3000/g, ' ').trim();
  // 2026年8月5日 / 2026年8月5日 16时00分 / 2026年8月5日 下午4时00分
  const cn = s.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?(.*)$/);
  if (cn) {
    let h = 0, mi = 0, sec = 0;
    const tail = cn[4] || '';
    const tm = tail.match(/(上午|下午)?\s*(\d{1,2})\s*(?:时|:)\s*(\d{1,2})(?:\s*(?:分|:)\s*(\d{1,2}))?/);
    if (tm) {
      h = Number(tm[2]); mi = Number(tm[3]); sec = Number(tm[4] || 0);
      if (tm[1] === '下午' && h < 12) h += 12;
      if (tm[1] === '上午' && h === 12) h = 0;
    }
    return validDate(Number(cn[1]), Number(cn[2]), Number(cn[3]), h, mi, sec);
  }
  // 2025.4.18 -> 2025/4/18
  if (/^\d{4}\.\d{1,2}\.\d{1,2}(?:[ T].*)?$/.test(s)) {
    s = s.replace(/\./g, '/');
  }
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.\d+)?)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?$/);
  if (m) {
    return validDate(
      Number(m[1]), Number(m[2]), Number(m[3]),
      Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)
    );
  }
  // 20260805 / 20260805163000
  m = s.match(/^(\d{4})(\d{2})(\d{2})(?:\s*(\d{2}):?(\d{2})(?::?(\d{2}))?)?$/);
  if (m) {
    return validDate(
      Number(m[1]), Number(m[2]), Number(m[3]),
      Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)
    );
  }
  // 4/18/2025 or 04/18/2025 14:30 (美式，dateutil 兜底)
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (m) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (mo >= 1 && mo <= 12) {
      return validDate(
        Number(m[3]), mo, d,
        Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)
      );
    }
  }
  // 兜底：Date.parse（英文月份等）
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return new Date(t);
  return null;
}

/** 本地时间 Date -> 'YYYY-MM-DDTHH:mm:ss'（对齐 Python naive datetime.isoformat） */
function toIso(dt) {
  if (!(dt instanceof Date) || Number.isNaN(dt.getTime())) return null;
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
}

/** ISO 字符串 -> 本地 Date（无时区视为本地） */
function fromIso(s) {
  if (!s) return null;
  if (s instanceof Date) return s;
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return parseDate(s);
  return validDate(
    Number(m[1]), Number(m[2]), Number(m[3]),
    Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)
  );
}

/** 日期展示：YYYY-MM-DD */
function fmtDate(dt) {
  if (!(dt instanceof Date) || Number.isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

/** 日期时间展示：YYYY-MM-DD HH:mm:ss */
function fmtDateTime(dt) {
  if (!(dt instanceof Date) || Number.isNaN(dt.getTime())) return '';
  return `${fmtDate(dt)} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
}

/** 用于列名匹配的规范化：去除换行符和空格 */
function normalizeForMatch(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[\r\n]/g, '').replace(/ /g, '');
}

/** 普通安全字符串：trim 后空则 null */
function safeStr(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

/** 判断是否空值（null/undefined/空串） */
function isBlank(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

module.exports = {
  pad2,
  cleanAmount,
  excelSerialToDate,
  parseDate,
  toIso,
  fromIso,
  fmtDate,
  fmtDateTime,
  normalizeForMatch,
  safeStr,
  isBlank
};
