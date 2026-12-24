/**
 * 统一用户接口客户端（bjzcc-api）
 * 修改记录：2026-12-23 档案系统接入统一登录，内部调用 /system/*，不走 /mem/*
 * 修改记录：2026-12-24 区分「服务地址/响应异常」与「账号密码错误」，避免配置问题被误报为密码错误
 */
const fetch = require('node-fetch');
const config = require('../config');

const GETINFO_CACHE_MS = 30 * 1000;
const getInfoCache = new Map();

function baseUrl() {
  return String(config.unifiedAuth.baseUrl || '').trim().replace(/\/+$/, '');
}

function appHeaders(extra = {}) {
  return {
    'Content-Type': 'application/json',
    'X-App-Id': config.unifiedAuth.appId,
    ...extra
  };
}

function serviceConfigError(message) {
  const error = new Error(message);
  error.status = 503;
  return error;
}

/**
 * 解析统一接口 JSON；网络失败抛出带 status 的错误
 * @param {string} path
 * @param {object} [options]
 * @returns {Promise<{httpStatus:number, data:object|null}>}
 */
async function request(path, options = {}) {
  const base = baseUrl();
  if (!base) {
    throw serviceConfigError('未配置统一登录服务地址（UNIFIED_AUTH_BASE_URL），请联系管理员配置后重启服务');
  }
  const url = base + path;
  let res;
  try {
    res = await fetch(url, {
      method: options.method || 'GET',
      headers: appHeaders(options.headers || {}),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      timeout: options.timeout || 15000
    });
  } catch (err) {
    const error = new Error('统一登录服务不可用，请检查服务器网络或 UNIFIED_AUTH_BASE_URL 配置');
    error.status = 503;
    error.cause = err;
    throw error;
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { httpStatus: res.status, data: data && typeof data === 'object' ? data : null };
}

function failMessage(payload, fallback) {
  if (!payload) return fallback;
  return payload.msg || payload.message || payload.error || fallback;
}

/**
 * 账号密码登录，成功返回统一 token
 * 注意：这里的账号密码是「公司统一用户系统」的账号密码，不是原档案系统本地账号密码
 * @param {string} username
 * @param {string} password
 * @returns {Promise<string>}
 */
async function login(username, password) {
  const { httpStatus, data } = await request('/system/login', {
    method: 'POST',
    body: { username, password }
  });
  // 网关直接返回 HTTP 401/403 时按账号密码错误处理
  if (!data && (httpStatus === 401 || httpStatus === 403)) {
    const error = new Error('用户名或密码错误');
    error.status = 401;
    throw error;
  }
  // HTTP 非 200 或返回非 JSON（如地址写错、带了多余路径返回 404 页面）→ 配置/服务异常，不能当作密码错误
  if ((httpStatus !== 200 && httpStatus !== 401 && httpStatus !== 403) || !data) {
    console.warn(`[统一登录] 登录接口响应异常: url=${baseUrl()}/system/login HTTP=${httpStatus}`);
    throw serviceConfigError(`统一登录接口响应异常（HTTP ${httpStatus}），请检查 UNIFIED_AUTH_BASE_URL 配置（应为 http://IP:8670，不要带 /system 等后缀）`);
  }
  if (data.code !== 0 || !data.data || !data.data.token) {
    const msg = failMessage(data, '用户名或密码错误');
    console.warn(`[统一登录] 登录被拒绝: username=${username} code=${data.code} msg=${msg}`);
    const error = new Error(msg);
    error.status = 401;
    error.unifiedCode = data.code;
    throw error;
  }
  return data.data.token;
}

/**
 * 校验统一 token 并返回当前用户、角色
 * @param {string} token
 * @param {boolean} [useCache=true]
 * @returns {Promise<{ user: object, roles: string[] }>}
 */
async function getInfo(token, useCache = true) {
  const cacheKey = String(token || '');
  if (useCache && cacheKey) {
    const hit = getInfoCache.get(cacheKey);
    if (hit && hit.expireAt > Date.now()) return hit.value;
  }

  const { httpStatus, data } = await request('/system/user/getInfo', {
    headers: { Authorization: 'Bearer ' + token }
  });
  // 统一侧判定 token 无效（网关 HTTP 401/403 或响应 code=-401）→ 登录已过期
  if (httpStatus === 401 || httpStatus === 403) {
    getInfoCache.delete(cacheKey);
    const error = new Error('登录已过期，请重新登录');
    error.status = 401;
    throw error;
  }
  if (httpStatus !== 200 || !data) {
    console.warn(`[统一登录] getInfo 接口响应异常: HTTP=${httpStatus}`);
    throw serviceConfigError(`统一登录服务响应异常（HTTP ${httpStatus}），请检查 UNIFIED_AUTH_BASE_URL 配置`);
  }
  if (data.code !== 0 || !data.data || !data.data.user) {
    getInfoCache.delete(cacheKey);
    const error = new Error(failMessage(data, '登录已过期，请重新登录'));
    error.status = 401;
    throw error;
  }
  const value = {
    user: data.data.user,
    roles: Array.isArray(data.data.roles) ? data.data.roles : []
  };
  if (cacheKey) {
    getInfoCache.set(cacheKey, { value, expireAt: Date.now() + GETINFO_CACHE_MS });
  }
  return value;
}

/**
 * 个人资料（含部门树信息）
 * @param {string} token
 * @returns {Promise<object>}
 */
async function getProfile(token) {
  const { httpStatus, data } = await request('/system/user/profile', {
    headers: { Authorization: 'Bearer ' + token }
  });
  if (httpStatus !== 200 || !data) {
    throw serviceConfigError(`统一登录服务响应异常（HTTP ${httpStatus}）`);
  }
  if (data.code !== 0 || !data.data) {
    const error = new Error(failMessage(data, '获取用户资料失败'));
    error.status = 401;
    throw error;
  }
  return data.data;
}

/**
 * 修改当前用户密码
 * @param {string} token
 * @param {string} oldPassword
 * @param {string} newPassword
 */
async function updatePassword(token, oldPassword, newPassword) {
  const { httpStatus, data } = await request('/system/user/updatePwd', {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + token },
    body: { oldPassword, newPassword }
  });
  if (httpStatus !== 200 || !data) {
    throw serviceConfigError(`统一登录服务响应异常（HTTP ${httpStatus}）`);
  }
  if (data.code !== 0) {
    const error = new Error(failMessage(data, '密码修改失败'));
    error.status = data.code === -401 ? 401 : 400;
    throw error;
  }
}

/**
 * 退出统一登录
 * @param {string} token
 */
async function logout(token) {
  if (!token) return;
  try {
    await request('/system/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token }
    });
  } catch (err) {
    console.warn('[统一登录] 退出失败:', err.message);
  }
  getInfoCache.delete(String(token));
}

function clearCache(token) {
  if (token) getInfoCache.delete(String(token));
}

module.exports = {
  login,
  getInfo,
  getProfile,
  updatePassword,
  logout,
  clearCache
};
