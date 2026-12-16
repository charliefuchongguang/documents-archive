/**
 * MinerU HTTP 客户端（兼容 4.x V1 Router 与 3.x /tasks 两套协议）
 *
 * - 4.x（默认，config.mineru.apiVersion === '4'）：
 *   POST /v1/tasks（JSON 清单）→ PUT upload.url → GET /v1/tasks/{id} → GET /v1/files/{file_id}/content
 *   结果 ZIP 含 markdown.md / markdown_zcc.md / zcc_ocr.json 等
 * - 3.x（MINERU_API_VERSION=3 回退）：
 *   POST /tasks（multipart）→ GET /tasks/{id} → GET /tasks/{id}/result
 *
 * 对外方法签名保持不变：submitTask / getTaskStatus / downloadResultZip / baseUrl / remarkFromPayload
 */
const fetch = require('node-fetch');
const FormData = require('form-data');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const fileTypes = require('../utils/fileTypes');

function isV4() {
  return config.mineru.apiVersion !== '3';
}

/* ============================================================
 * 3.x（旧版 /tasks 协议）
 * ============================================================ */

/**
 * @returns {string}
 */
function baseUrlV3() {
  return String(config.mineru.baseUrl || '').trim().replace(/\/+$/, '');
}

/**
 * @returns {string}
 */
function tasksUrl() {
  return `${baseUrlV3()}/tasks`;
}

/**
 * @param {string} mineruTaskId
 * @returns {string}
 */
function taskStatusUrl(mineruTaskId) {
  return `${baseUrlV3()}/tasks/${mineruTaskId}`;
}

/**
 * @param {string} mineruTaskId
 * @returns {string}
 */
function taskResultUrl(mineruTaskId) {
  return `${baseUrlV3()}/tasks/${mineruTaskId}/result`;
}

/**
 * @returns {number}
 */
function httpTimeoutMs() {
  return Number(config.mineru.parseTimeoutMs) || 300000;
}

/**
 * 3.x：上传文件，返回接口 JSON（含 task_id / status）
 * @param {string} filePath
 * @returns {Promise<object>}
 */
async function submitTaskV3(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`文件不存在: ${abs}`);
  }

  const fileName = path.basename(abs);
  const contentType = fileTypes.guessMimeType(fileName);
  const parseParams = config.mineru.parseParams || {};
  const formData = new FormData();
  formData.append('files', fs.createReadStream(abs), {
    filename: fileName,
    contentType,
  });
  for (const [key, value] of Object.entries(parseParams)) {
    formData.append(key, String(value));
  }

  const headers = {
    ...formData.getHeaders(),
    ...(config.mineru.parseHeaders || {}),
  };

  const response = await fetch(tasksUrl(), {
    method: 'POST',
    body: formData,
    headers,
    timeout: httpTimeoutMs(),
  });

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`MinerU 上传响应非 JSON (HTTP ${response.status}): ${text.slice(0, 500)}`);
  }

  if (!response.ok) {
    throw new Error(`MinerU 上传失败 HTTP ${response.status}: ${JSON.stringify(data).slice(0, 500)}`);
  }
  if (!data || typeof data !== 'object') {
    throw new Error(`MinerU 上传响应非对象: ${text.slice(0, 500)}`);
  }
  return data;
}

/**
 * @param {string} mineruTaskId
 * @returns {Promise<object>}
 */
async function getTaskStatusV3(mineruTaskId) {
  const response = await fetch(taskStatusUrl(mineruTaskId), {
    method: 'GET',
    headers: config.mineru.parseHeaders || {},
    timeout: httpTimeoutMs(),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`MinerU 状态响应非 JSON (HTTP ${response.status}): ${text.slice(0, 500)}`);
  }
  if (!response.ok) {
    throw new Error(`MinerU 状态查询失败 HTTP ${response.status}: ${JSON.stringify(data).slice(0, 500)}`);
  }
  if (!data || typeof data !== 'object') {
    throw new Error(`MinerU 状态响应非对象: ${text.slice(0, 500)}`);
  }
  return data;
}

/**
 * @param {Response} response
 * @param {string} dest
 */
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
 * 3.x：流式下载结果 zip
 * @param {string} mineruTaskId
 * @param {string} destPath
 * @returns {Promise<string>}
 */
async function downloadResultZipV3(mineruTaskId, destPath) {
  const dest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  const response = await fetch(taskResultUrl(mineruTaskId), {
    method: 'GET',
    headers: config.mineru.parseHeaders || {},
    timeout: httpTimeoutMs(),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`MinerU 下载结果失败 HTTP ${response.status}: ${detail.slice(0, 500)}`);
  }

  return pipeResponseToFile(response, dest);
}

/* ============================================================
 * 4.x（V1 Router 协议）
 * ============================================================ */

function baseUrlV4() {
  return String(config.mineru.v4BaseUrl || '').trim().replace(/\/+$/, '');
}

function v4Url(relPath) {
  return `${baseUrlV4()}${relPath}`;
}

/**
 * 服务端返回的绝对地址在反代前缀/自签证书场景下可能不可用；
 * 优先用配置的 base 自行拼装，仅在缺少 ID 时兜底改写返回 URL。
 * @param {string} rawUrl
 * @returns {string}
 */
function fixReturnedUrl(rawUrl) {
  let u = String(rawUrl || '');
  const base = baseUrlV4();
  if (!u) return u;
  if (base.startsWith('https://') && u.startsWith('http://')) {
    u = 'https://' + u.slice('http://'.length);
  }
  const prefixMatch = base.match(/^(https?:\/\/[^/]+)(\/.+)$/);
  if (prefixMatch) {
    const prefix = prefixMatch[2];
    if (!u.includes(prefix)) {
      const m = u.match(/^(https?:\/\/[^/]+)(\/.*)$/);
      if (m) u = `${m[1]}${prefix}${m[2]}`;
    }
  }
  return u;
}

async function v4JsonRequest(relPath, options = {}) {
  const url = v4Url(relPath);
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(config.mineru.parseHeaders || {}),
      ...(options.headers || {}),
    },
    body: options.body,
    timeout: options.timeout || httpTimeoutMs(),
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`MinerU 4.x 响应非 JSON (HTTP ${response.status}): ${text.slice(0, 500)}`);
  }
  if (!response.ok) {
    const errMsg = data && data.error
      ? `${data.error.code || ''} ${data.error.message || ''}`.trim()
      : JSON.stringify(data).slice(0, 500);
    throw new Error(`MinerU 4.x 请求失败 HTTP ${response.status}: ${errMsg}`);
  }
  return data;
}

/**
 * 4.x：创建任务并上传文件（同文件命中服务端指纹预检时不需上传）
 * @param {string} filePath
 * @returns {Promise<object>} 归一化为 { task_id, status, ... }
 */
async function submitTaskV4(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`文件不存在: ${abs}`);
  }
  const fileName = path.basename(abs);
  // 4.x 仅接受纯文件名；去掉路径分隔符及非法字符
  const safeName = fileName.replace(/[\\/:]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '_') || 'file';
  const data = fs.readFileSync(abs);
  const sha256sum = crypto.createHash('sha256').update(data).digest('hex');

  const body = {
    tier: config.mineru.v4Tier || 'standard',
    output_formats: config.mineru.v4OutputFormats || ['default'],
    files: [{ file_name: safeName, bytes: data.length, sha256sum }],
  };
  const created = await v4JsonRequest('/v1/tasks', {
    method: 'POST',
    body: JSON.stringify(body),
    timeout: Math.max(httpTimeoutMs(), 120000),
  });
  const taskId = String(created.task_id || '').trim();
  if (!taskId) {
    throw new Error(`MinerU 4.x 创建任务未返回 task_id: ${JSON.stringify(created).slice(0, 300)}`);
  }
  const item = (Array.isArray(created.files) && created.files[0]) || {};

  // 服务端哈希预检命中时没有 upload 字段，直接进入 pending/completed
  if (item.upload && item.upload.url && item.file_id) {
    const uploadUrl = v4Url(`/v1/tasks/${encodeURIComponent(taskId)}/uploads/${encodeURIComponent(item.file_id)}`);
    const headers = {
      ...(item.upload.headers || {}),
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(data.length),
    };
    const upRes = await fetch(uploadUrl, {
      method: 'PUT',
      body: data,
      headers,
      timeout: Math.max(httpTimeoutMs(), 600000),
    });
    if (!upRes.ok) {
      const detail = await upRes.text().catch(() => '');
      throw new Error(`MinerU 4.x 上传失败 HTTP ${upRes.status}: ${detail.slice(0, 500)}`);
    }
  }

  return {
    task_id: taskId,
    file_id: item.file_id || '',
    status: item.status || created.status || 'pending',
    raw: created,
  };
}

/**
 * 4.x：查询任务状态并归一化为与 3.x 兼容的 { status, error, files, ... }
 * 状态映射：waiting-file/pending/running → 保持；completed/partial/failed/canceled → 归一化
 * @param {string} mineruTaskId
 * @returns {Promise<object>}
 */
async function getTaskStatusV4(mineruTaskId) {
  const task = await v4JsonRequest(`/v1/tasks/${encodeURIComponent(mineruTaskId)}`, { method: 'GET' });
  const files = Array.isArray(task.files) ? task.files : [];
  const file = files[0] || {};
  const taskStatus = String(task.status || '');
  let status = taskStatus;
  let error = task.error || null;

  if (taskStatus === 'completed') {
    if (file && file.status && file.status !== 'completed') {
      status = 'failed';
      error = error || file.error || { code: 'file_failed', message: `文件状态异常：${file.status}` };
    }
  } else if (taskStatus === 'partial') {
    if (file && file.status === 'completed') {
      status = 'completed';
    } else {
      status = 'failed';
      error = error || file.error || { code: 'partial', message: '部分文件解析失败' };
    }
  } else if (taskStatus === 'failed') {
    error = error || file.error || { code: 'failed', message: 'MinerU 任务失败' };
  } else if (taskStatus === 'canceled') {
    status = 'cancelled';
  }

  return {
    ...task,
    status,
    error,
    files,
  };
}

/**
 * 4.x：下载结果包并写入 destPath
 * @param {string} mineruTaskId
 * @param {string} destPath
 * @returns {Promise<string>}
 */
async function downloadResultZipV4(mineruTaskId, destPath) {
  const dest = path.resolve(destPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  const task = await v4JsonRequest(`/v1/tasks/${encodeURIComponent(mineruTaskId)}`, { method: 'GET' });
  const file = (Array.isArray(task.files) && task.files[0]) || {};
  let url = '';
  if (file.file_id) {
    url = v4Url(`/v1/files/${encodeURIComponent(file.file_id)}/content`);
  } else if (file.result_url) {
    url = fixReturnedUrl(file.result_url);
  }
  if (!url) {
    throw new Error('MinerU 4.x 任务无可用结果文件（result_url/file_id 均为空）');
  }

  const response = await fetch(url, {
    method: 'GET',
    headers: { ...(config.mineru.parseHeaders || {}) },
    timeout: Math.max(httpTimeoutMs(), 300000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`MinerU 4.x 下载结果失败 HTTP ${response.status}: ${detail.slice(0, 500)}`);
  }
  // node-fetch 默认自动解压 Content-Encoding: gzip
  return pipeResponseToFile(response, dest);
}

/* ============================================================
 * 版本分派
 * ============================================================ */

/**
 * 当前生效的服务基地址（按协议版本）
 * @returns {string}
 */
function baseUrl() {
  return isV4() ? baseUrlV4() : baseUrlV3();
}

/**
 * @param {string} filePath
 * @returns {Promise<object>}
 */
async function submitTask(filePath) {
  return isV4() ? submitTaskV4(filePath) : submitTaskV3(filePath);
}

/**
 * @param {string} mineruTaskId
 * @returns {Promise<object>}
 */
async function getTaskStatus(mineruTaskId) {
  return isV4() ? getTaskStatusV4(mineruTaskId) : getTaskStatusV3(mineruTaskId);
}

/**
 * @param {string} mineruTaskId
 * @param {string} destPath
 * @returns {Promise<string>}
 */
async function downloadResultZip(mineruTaskId, destPath) {
  return isV4() ? downloadResultZipV4(mineruTaskId, destPath) : downloadResultZipV3(mineruTaskId, destPath);
}

/**
 * 健康检查地址（按版本）
 * @returns {string}
 */
function healthUrl() {
  if (isV4()) return `${baseUrlV4()}/v1/health`;
  return config.mineru.healthUrl || `${baseUrlV3()}/health`;
}

/**
 * @param {object} data
 * @param {number} [maxLen]
 * @returns {string}
 */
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

module.exports = {
  isV4,
  baseUrl,
  healthUrl,
  tasksUrl,
  taskStatusUrl,
  taskResultUrl,
  submitTask,
  getTaskStatus,
  downloadResultZip,
  remarkFromPayload,
};
