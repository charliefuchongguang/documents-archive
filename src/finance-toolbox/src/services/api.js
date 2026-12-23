const TOKEN_KEY = 'archive-helper-token'
const BASE = '/api/finance-tools'

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

function authHeaders(extra = {}) {
  const headers = { ...extra }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

async function parseError(res, data) {
  const msg = (data && (data.error || data.message)) || `请求失败（${res.status}）`
  return new ApiError(msg, res.status)
}

/** JSON 请求 */
export async function apiRequest(path, { method = 'GET', body } = {}) {
  const headers = authHeaders({ 'Content-Type': 'application/json' })
  let res
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
  } catch {
    throw new ApiError('网络连接失败，请检查网络后重试。', 0)
  }
  let data = null
  try { data = await res.json() } catch { /* ignore */ }
  if (!res.ok) throw await parseError(res, data)
  return data
}

/** multipart 上传（FormData） */
export async function uploadRequest(path, formData, method = 'POST') {
  let res
  try {
    res = await fetch(BASE + path, {
      method,
      headers: authHeaders(),
      body: formData
    })
  } catch {
    throw new ApiError('网络连接失败，请检查网络后重试。', 0)
  }
  let data = null
  try { data = await res.json() } catch { /* ignore */ }
  if (!res.ok) throw await parseError(res, data)
  return data
}

function filenameFromDisposition(disposition) {
  if (!disposition) return ''
  const star = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (star) {
    try { return decodeURIComponent(star[1].trim()) } catch { /* ignore */ }
  }
  const plain = disposition.match(/filename="?([^";]+)"?/i)
  return plain ? plain[1] : ''
}

/**
 * 下载文件（GET / POST），返回 { filename, blob }
 * @param {string} path
 * @param {{method?: string, fallbackName?: string, body?: object}} opts
 */
export async function downloadRequest(path, { method = 'GET', fallbackName = 'download', body } = {}) {
  let res
  try {
    const headers = authHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    res = await fetch(BASE + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
  } catch {
    throw new ApiError('网络连接失败，请检查网络后重试。', 0)
  }
  if (!res.ok) {
    let data = null
    try { data = await res.json() } catch { /* ignore */ }
    throw await parseError(res, data)
  }
  const blob = await res.blob()
  let filename = filenameFromDisposition(res.headers.get('Content-Disposition'))
  if (!filename) {
    const xName = res.headers.get('X-Export-Filename')
    if (xName) { try { filename = decodeURIComponent(xName) } catch { /* ignore */ } }
  }
  return { filename: filename || fallbackName, blob }
}

/** 触发浏览器下载 */
export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export async function downloadFile(path, opts = {}) {
  const { filename, blob } = await downloadRequest(path, opts)
  triggerBlobDownload(blob, filename)
  return filename
}
