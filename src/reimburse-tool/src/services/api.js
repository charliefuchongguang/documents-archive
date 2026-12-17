const TOKEN_KEY = 'archive-helper-token'
const BASE = '/api/reimburse'

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // 忽略
  }
}

export class ApiError extends Error {
  constructor(message, status = 0, code) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

/**
 * 统一 API 请求封装（复用归档系统 JWT）
 * @param {string} path - 以 / 开头，不含 /api/reimburse 前缀
 * @param {object} [opts] - { method, body, auth }
 */
export async function apiRequest(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  const token = getToken()
  if (auth && token) headers.Authorization = `Bearer ${token}`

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
  try {
    data = await res.json()
  } catch {
    // 无 JSON 响应体
  }

  if (!res.ok) {
    const msg = data?.message || data?.error || `请求失败（${res.status}）`
    throw new ApiError(msg, res.status, data?.code)
  }
  return data
}