/**
 * MinerU 官方服务客户端（mineru.net 精准解析 API）
 *
 * 认证：
 * - 直接配置 MINERU_OFFICIAL_TOKEN（API Token）时作为 Bearer Token 使用
 * - 或配置 Access Key ID / Secret Access Key（OpenXLab AK/SK）：
 *   调用 OpenXLab 开放接口 auth → HMAC 签名 → getJwt 换取 JWT，内存缓存至过期
 *
 * 文件解析流程（本地文件）：
 * - POST /api/v4/file-urls/batch 申请上传链接 → PUT 上传 → GET /api/v4/extract-results/batch/{batch_id} 轮询
 * - 完成后下载 full_zip_url 并交给通用 worker 解压提取 Markdown
 */
const fetch = require('node-fetch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');

const DEFAULT_TIMEOUT_MS = 120000;
const UPLOAD_TIMEOUT_MS = 600000;
const MAX_FILE_BYTES = 200 * 1024 * 1024;

let tokenCache = {
  jwt: '',
  expiresAt: 0,
  refreshToken: '',
  refreshExpiresAt: 0,
  ssoUid: '',
};

function cfg() {
  return config.mineruOfficial || {};
}

function baseUrl() {
  return String(cfg().baseUrl || 'https://mineru.net/api/v4').trim().replace(/\/+$/, '');
}

function isConfigured() {
  const c = cfg();
  return !!(c.token || (c.accessKeyId && c.secretAccessKey));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 解析 OpenXLab 开放接口的响应层级
 * 典型结构：{ msgCode:'10000', data:{ msgCode:'10000', data:{...} } }
 */
function unwrapAuthPayload(json, action) {
  if (!json || typeof json !== 'object') {
    throw new Error(`OpenXLab 鉴权响应为空（${action}）`);
  }
  if (json.msgCode != null && String(json.msgCode) !== '10000') {
    throw new Error(`OpenXLab 鉴权失败（${action}）: ${json.msg || json.msgCode}`);
  }
  const layer1 = json.data;
  if (!layer1 || typeof layer1 !== 'object') {
    throw new Error(`OpenXLab 鉴权响应缺少 data（${action}）`);
  }
  if (layer1.msgCode != null && String(layer1.msgCode) !== '10000') {
    throw new Error(`OpenXLab 鉴权失败（${action}）: ${layer1.msg || layer1.msgCode}`);
  }
  if (layer1.data !== undefined) {
    if (layer1.data == null || typeof layer1.data !== 'object') {
      throw new Error(`OpenXLab 鉴权响应缺少 data.data（${action}）`);
    }
    return layer1.data;
  }
  return layer1;
}

async function postAuthJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
    timeout: DEFAULT_TIMEOUT_MS,
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`OpenXLab 鉴权响应非 JSON (HTTP ${response.status}): ${text.slice(0, 300)}`);
  }
  if (!response.ok) {
    throw new Error(`OpenXLab 鉴权请求失败 HTTP ${response.status}: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return data;
}

function parseExpiration(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  // OpenXLab 返回格式形如 2026-12-23 16:04:05（北京时间，无时区）
  const withTz = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}+08:00` : s;
  const t = Date.parse(withTz);
  return Number.isFinite(t) ? t : 0;
}

function buildSignature(secretAccessKey, nonce, algorithm) {
  const algoRaw = String(algorithm || 'HmacSHA1').trim();
  const algo = (algoRaw.toLowerCase().startsWith('hmac') ? algoRaw.slice(4) : algoRaw).toLowerCase();
  const supported = ['sha1', 'sha256', 'sha384', 'sha512', 'md5'];
  const digest = supported.includes(algo) ? algo : 'sha1';
  return crypto.createHmac(digest, String(secretAccessKey).trim()).update(String(nonce)).digest('base64');
}

/**
 * 获取官方 API 使用的 JWT（带内存缓存）
 * @returns {Promise<string>}
 */
async function getAccessToken() {
  const c = cfg();
  if (c.token) return c.token;
  if (!c.accessKeyId || !c.secretAccessKey) {
    throw new Error('未配置 MinerU 官方服务凭证（MINERU_OFFICIAL_ACCESS_KEY_ID / MINERU_OFFICIAL_SECRET_ACCESS_KEY 或 MINERU_OFFICIAL_TOKEN）');
  }
  const now = Date.now();
  if (tokenCache.jwt && tokenCache.expiresAt && now < tokenCache.expiresAt - 60000) {
    return tokenCache.jwt;
  }

  const authBase = String(c.authBaseUrl || '').trim().replace(/\/+$/, '');
  if (!authBase) throw new Error('未配置 OpenXLab 鉴权地址');

  const authRaw = await postAuthJson(`${authBase}/auth`, { ak: c.accessKeyId });
  const authData = unwrapAuthPayload(authRaw, 'auth');
  const nonce = String(authData.nonce || '').trim();
  if (!nonce) throw new Error('OpenXLab auth 未返回 nonce');
  const d = buildSignature(c.secretAccessKey, nonce, authData.algorithm);

  const jwtRaw = await postAuthJson(`${authBase}/getJwt`, { ak: c.accessKeyId, d });
  const jwtData = unwrapAuthPayload(jwtRaw, 'getJwt');
  const jwt = String(jwtData.jwt || '').trim();
  if (!jwt) throw new Error('OpenXLab getJwt 未返回 jwt');
  tokenCache = {
    jwt,
    expiresAt: parseExpiration(jwtData.expiration) || (now + 45 * 60 * 1000),
    refreshToken: String(jwtData.refresh_token || ''),
    refreshExpiresAt: parseExpiration(jwtData.refresh_expiration),
    ssoUid: String(jwtData.sso_uid || ''),
  };
  return jwt;
}

function resetTokenCache() {
  tokenCache = { jwt: '', expiresAt: 0, refreshToken: '', refreshExpiresAt: 0, ssoUid: '' };
}

async function officialJsonRequest(relPath, options = {}) {
  const token = await getAccessToken();
  const url = `${baseUrl()}${relPath}`;
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    timeout: options.timeout || DEFAULT_TIMEOUT_MS,
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`MinerU 官方 API 响应非 JSON (HTTP ${response.status}): ${text.slice(0, 300)}`);
  }
  if (!response.ok) {
    throw new Error(`MinerU 官方 API 请求失败 HTTP ${response.status}: ${JSON.stringify(data).slice(0, 400)}`);
  }
  if (data && data.code !== undefined && Number(data.code) !== 0) {
    throw new Error(`MinerU 官方 API 返回错误 code=${data.code}: ${data.msg || ''}`);
  }
  return data;
}

/**
 * 提交本地文件解析任务（申请上传链接 → PUT 上传）
 * @param {string} filePath
 * @param {{ dataId?: string }} [options]
 * @returns {Promise<{task_id: string, batch_id: string, status: string, raw: object}>}
 */
async function submitTask(filePath, options = {}) {
  const abs = path.resolve(String(filePath || ''));
  if (!abs || !fs.existsSync(abs)) {
    throw new Error(`文件不存在: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error('待解析文件为空');
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`文件大小超过 MinerU 官方 API 限制（${Math.round(stat.size / 1024 / 1024)}MB > 200MB）`);
  }

  const fileName = path.basename(abs);
  const c = cfg();
  const dataIdRaw = String(options.dataId || path.basename(path.dirname(abs)) || crypto.randomUUID());
  const dataId = dataIdRaw.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 128) || crypto.randomUUID();

  const body = {
    files: [
      {
        name: fileName,
        data_id: dataId,
        is_ocr: c.isOcr !== false,
      },
    ],
    model_version: c.modelVersion || 'vlm',
    language: c.language || 'ch',
    enable_formula: c.enableFormula !== false,
    enable_table: c.enableTable !== false,
  };
  const created = await officialJsonRequest('/file-urls/batch', {
    method: 'POST',
    body,
    timeout: Math.max(DEFAULT_TIMEOUT_MS, 180000),
  });
  const createdData = (created && created.data) || {};
  const batchId = String(createdData.batch_id || '').trim();
  const uploadUrls = Array.isArray(createdData.file_urls) ? createdData.file_urls : [];
  const uploadUrl = String(uploadUrls[0] || '').trim();
  if (!batchId || !uploadUrl) {
    throw new Error(`MinerU 官方 API 未返回 batch_id 或上传链接: ${JSON.stringify(created).slice(0, 400)}`);
  }

  const fileBuffer = fs.readFileSync(abs);
  // 官方返回的 headers 参与 OSS 签名校验（如 Content-Type: image/png），上传时必须原样携带
  const uploadHeaders = {};
  if (Array.isArray(createdData.headers)) {
    createdData.headers.forEach((h) => {
      if (h && typeof h === 'object') Object.assign(uploadHeaders, h);
    });
  } else if (createdData.headers && typeof createdData.headers === 'object') {
    Object.assign(uploadHeaders, createdData.headers);
  }
  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: uploadHeaders,
    body: fileBuffer,
    timeout: UPLOAD_TIMEOUT_MS,
  });
  if (![200, 201, 204].includes(uploadRes.status)) {
    const detail = await uploadRes.text().catch(() => '');
    throw new Error(`MinerU 官方文件上传失败 HTTP ${uploadRes.status}: ${detail.slice(0, 300)}`);
  }

  return {
    task_id: batchId,
    batch_id: batchId,
    data_id: dataId,
    status: 'pending',
    raw: created,
  };
}

/**
 * 查询批量任务结果并归一化状态（与 worker 约定兼容）
 * @param {string} batchId
 * @returns {Promise<object>}
 */
async function getTaskStatus(batchId) {
  const id = String(batchId || '').trim();
  if (!id) throw new Error('缺少 MinerU 官方任务 batch_id');
  let res;
  try {
    res = await officialJsonRequest(`/extract-results/batch/${encodeURIComponent(id)}`, { method: 'GET' });
  } catch (e) {
    // 上传完成后任务入库有短暂延迟，-60012 视为排队中继续轮询
    if (/code=-60012/.test(String(e && e.message || ''))) {
      return { task_id: id, status: 'pending', state: 'pending', error: null, files: [], full_zip_url: '', raw: null };
    }
    throw e;
  }
  const data = (res && res.data) || {};
  const list = Array.isArray(data.extract_result) ? data.extract_result : [];
  const item = list[0] || {};
  const stateRaw = String(item.state || '').trim().toLowerCase();
  let status = stateRaw || 'pending';
  let error = null;
  if (stateRaw === 'done') {
    status = 'completed';
  } else if (stateRaw === 'failed') {
    status = 'failed';
    error = {
      code: item.err_code || 'failed',
      message: item.err_msg || 'MinerU 官方解析失败',
    };
  }
  return {
    task_id: id,
    status,
    state: stateRaw,
    error,
    files: item.full_zip_url
      ? [{ file_name: item.file_name || '', result_url: item.full_zip_url }]
      : [],
    full_zip_url: item.full_zip_url || '',
    extract_progress: item.extract_progress || null,
    raw: res,
  };
}

async function pipeResponseToFile(response, dest) {
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    response.body.pipe(out);
    response.body.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
  });
  return dest;
}

/**
 * 下载官方解析结果 ZIP
 * @param {string} batchId
 * @param {string} destPath
 * @returns {Promise<string>}
 */
async function downloadResultZip(batchId, destPath) {
  const dest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const state = await getTaskStatus(batchId);
  const zipUrl = String(state.full_zip_url || '').trim();
  if (!zipUrl) {
    throw new Error(`MinerU 官方任务已完成但未返回 full_zip_url (batch_id=${batchId})`);
  }
  const response = await fetch(zipUrl, {
    method: 'GET',
    timeout: UPLOAD_TIMEOUT_MS,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`MinerU 官方结果下载失败 HTTP ${response.status}: ${detail.slice(0, 300)}`);
  }
  return pipeResponseToFile(response, dest);
}

function remarkFromPayload(data, maxLen = 4000) {
  let text;
  try {
    text = JSON.stringify(data);
  } catch (e) {
    text = String(data);
  }
  if (text.length > maxLen) {
    return `${text.slice(0, maxLen - 3)}...`;
  }
  return text;
}

/**
 * 检查官方服务连通性（换取 JWT 并查询额度）
 * @returns {Promise<{success: boolean, message: string}>}
 */
async function checkConnection() {
  try {
    if (!isConfigured()) {
      return { success: false, message: '未配置 MinerU 官方服务凭证' };
    }
    resetTokenCache();
    await getAccessToken();
    const res = await officialJsonRequest('/quota', { method: 'GET', timeout: 15000 });
    const data = (res && res.data) || {};
    return {
      success: true,
      message: `MinerU 官方服务连接正常（model=${cfg().modelVersion || 'vlm'}，剩余额度 ${data.user_left_quota != null ? data.user_left_quota : '—'} 页）`,
    };
  } catch (error) {
    return { success: false, message: 'MinerU 官方服务连接失败: ' + error.message };
  }
}

module.exports = {
  isConfigured,
  baseUrl,
  getAccessToken,
  resetTokenCache,
  submitTask,
  getTaskStatus,
  downloadResultZip,
  remarkFromPayload,
  checkConnection,
};
