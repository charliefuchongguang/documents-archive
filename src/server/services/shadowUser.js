/**
 * 统一用户 → 本地影子用户
 * 本地 UUID 继续承接历史 created_by / user_id；部门、角色每次登录按统一库刷新
 * 修改记录：2026-12-23 接入统一登录
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { getDatabase } = require('../database/init');
const userMgmtDao = require('../database/userMgmtDao');

/** 统一库用户名与本地历史账号不一致时的对照（保留原 UUID） */
const USERNAME_ALIASES = {
  fuchongguang: 'fuchonguang'
};

/** 统一部门 ID → 本系统业务部门名称 */
const UNIFIED_DEPT_NAMES = {
  100: '公司领导',
  101: '中交建设',
  102: '中交咨询',
  103: '总办',
  104: '业务一部',
  105: '业务二部',
  106: '业务三部',
  107: '业务四部',
  108: '造价部',
  109: '平台部',
  200: '业务五部'
};

const ADMIN_ROLE_NAMES = ['超级管理员', '普通管理员'];
const INNER_ROLE_NAMES = ['内部用户'];
const OUTER_ROLE_NAMES = ['外部用户'];

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

/**
 * 是否属于本系统准入部门：100，或 101/102 及其下属
 * @param {number} deptId
 * @param {string} [ancestors]
 * @returns {boolean}
 */
function isAllowedDept(deptId, ancestors) {
  const id = Number(deptId) || 0;
  if (!id || id === 201) return false;
  if (id === 100 || id === 101 || id === 102) return true;
  const chain = String(ancestors || '')
    .split(',')
    .map((s) => Number(String(s).trim()))
    .filter((n) => n > 0);
  if (chain.includes(101) || chain.includes(102)) return true;
  return [103, 104, 105, 106, 107, 108, 109, 200].includes(id);
}

/**
 * 统一角色映射为本系统 admin / user
 * @param {{ isAdmin?: number, is_admin?: number }} uniUser
 * @param {string[]} roles
 * @returns {'admin'|'user'|null} null 表示拒绝登录
 */
function mapLocalRole(uniUser, roles) {
  const names = Array.isArray(roles) ? roles : [];
  if (names.some((n) => OUTER_ROLE_NAMES.includes(n))) return null;
  const isAdminFlag = Number(uniUser.isAdmin != null ? uniUser.isAdmin : uniUser.is_admin) === 1;
  if (isAdminFlag || names.some((n) => ADMIN_ROLE_NAMES.includes(n))) return 'admin';
  if (names.some((n) => INNER_ROLE_NAMES.includes(n)) || names.length === 0) return 'user';
  return 'user';
}

function ensureDepartmentByName(name) {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM departments WHERE name = ?').get(name);
  if (existing) return existing.id;
  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO departments (id, name, description, sort_order)
    VALUES (?, ?, ?, ?)
  `).run(id, name, '统一用户部门同步', 50);
  return id;
}

function resolveLocalDepartmentId(deptId, profile) {
  const id = Number(deptId) || 0;
  const profileName = profile && profile.dept && (profile.dept.deptName || profile.dept.dept_name);
  const name = UNIFIED_DEPT_NAMES[id] || profileName || '';
  if (!name) return null;
  const byName = userMgmtDao.getDepartmentByName(name);
  if (byName) return byName.id;
  return ensureDepartmentByName(name);
}

function findLocalUser(unifiedUsername, unifiedUserId) {
  const db = getDb();
  if (unifiedUserId) {
    const byUid = db.prepare('SELECT * FROM users WHERE unified_user_id = ?').get(String(unifiedUserId));
    if (byUid) return byUid;
  }
  const byName = db.prepare('SELECT * FROM users WHERE username = ?').get(unifiedUsername);
  if (byName) return byName;
  const alias = USERNAME_ALIASES[unifiedUsername];
  if (alias) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(alias) || null;
  }
  return null;
}

function safePhone(phone, excludeUserId) {
  const raw = String(phone || '').trim();
  if (!/^1\d{10}$/.test(raw)) return null;
  const hit = userMgmtDao.getUserByPhone(raw, excludeUserId || null);
  if (hit) return null;
  return raw;
}

/**
 * 解析本系统角色（扩展财务/部门负责人白名单）
 * - 外部用户 → null（拒绝登录）；统一管理员 → admin
 * - 统一用户名在 UNIFIED_FINANCE_USERS 白名单中 → finance
 * - 统一用户名在 UNIFIED_DEPT_MANAGER_USERS 白名单中（或统一角色名含「部门负责人」）→ dept_manager
 * - 白名单未配置时，保留本地已有 finance / dept_manager 角色，避免统一登录覆盖后丢失权限
 * - 其余 → user
 */
function resolveRoleCode(uniUser, roles, username, existing) {
  const base = mapLocalRole(uniUser, roles);
  if (base === null) return null;
  if (base === 'admin') return 'admin';
  const roleNames = Array.isArray(roles) ? roles : [];

  // 财务角色
  const financeUsers = config.unifiedAuth.financeUsers || [];
  if (financeUsers.length) {
    if (financeUsers.includes(username)) return 'finance';
  } else if (existing && existing.role === 'finance') {
    return 'finance';
  }

  // 部门负责人角色
  const deptManagers = config.unifiedAuth.deptManagerUsers || [];
  if (deptManagers.length) {
    return deptManagers.includes(username) ? 'dept_manager' : 'user';
  }
  if (roleNames.includes('部门负责人')) return 'dept_manager';
  if (existing && existing.role === 'dept_manager') return 'dept_manager';
  return 'user';
}

/**
 * 按统一用户资料创建或更新本地影子用户，返回带部门角色的本地用户
 * @param {object} params
 * @returns {object}
 */
function upsertShadowUser({ uniUser, roles, profile }) {
  const db = getDb();
  const unifiedUserId = String(uniUser.id);
  const username = String(uniUser.userName || uniUser.user_name || '').trim();
  const name = String(uniUser.userNickname || uniUser.user_nickname || username).trim() || username;
  const deptId = Number(uniUser.deptId || uniUser.dept_id || (profile && profile.deptId) || 0);
  const ancestors = profile && profile.dept ? (profile.dept.ancestors || '') : '';
  const statusNum = Number(uniUser.userStatus != null ? uniUser.userStatus : uniUser.user_status);
  if (statusNum === 0) {
    const error = new Error('账号已被禁用，请联系管理员');
    error.status = 403;
    throw error;
  }
  if (!isAllowedDept(deptId, ancestors)) {
    const error = new Error('当前账号不在本系统可用范围内');
    error.status = 403;
    throw error;
  }
  const existing = findLocalUser(username, unifiedUserId);
  const roleCode = resolveRoleCode(uniUser, roles, username, existing);
  if (!roleCode) {
    const error = new Error('外部用户不能登录本系统');
    error.status = 403;
    throw error;
  }

  const role = userMgmtDao.getRoleByCode(roleCode);
  if (!role) throw new Error('本地角色未初始化: ' + roleCode);
  const departmentId = resolveLocalDepartmentId(deptId, profile);
  const mobile = (profile && (profile.mobile || profile.phoneNum)) || '';

  if (existing) {
    const phone = safePhone(mobile, existing.id) || existing.phone || null;
    db.prepare(`
      UPDATE users
      SET username = ?, name = ?, phone = ?, role = ?, role_id = ?, department_id = ?,
          status = 'active', unified_user_id = ?, unified_dept_id = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(username, name, phone, roleCode, role.id, departmentId, unifiedUserId, deptId || null, existing.id);
    return userMgmtDao.getUserWithRelations(existing.id);
  }

  const id = crypto.randomUUID();
  const phone = safePhone(mobile, null);
  const passwordHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
  db.prepare(`
    INSERT INTO users (id, username, password_hash, name, phone, role, department_id, role_id, status, unified_user_id, unified_dept_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).run(id, username, passwordHash, name, phone, roleCode, departmentId, role.id, unifiedUserId, deptId || null);
  return userMgmtDao.getUserWithRelations(id);
}

function saveSession({ jti, userId, unifiedToken, expiresAt }) {
  const db = getDb();
  db.prepare(`
    INSERT OR REPLACE INTO auth_sessions (jti, user_id, unified_token, expires_at, created_at)
    VALUES (?, ?, ?, ?, datetime('now'))
  `).run(jti, userId, unifiedToken, expiresAt);
}

function getSession(jti) {
  if (!jti) return null;
  const db = getDb();
  return db.prepare('SELECT * FROM auth_sessions WHERE jti = ?').get(jti) || null;
}

function deleteSession(jti) {
  if (!jti) return;
  const db = getDb();
  db.prepare('DELETE FROM auth_sessions WHERE jti = ?').run(jti);
}

function deleteSessionsByUser(userId) {
  if (!userId) return;
  const db = getDb();
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
}

module.exports = {
  isAllowedDept,
  mapLocalRole,
  upsertShadowUser,
  saveSession,
  getSession,
  deleteSession,
  deleteSessionsByUser
};
