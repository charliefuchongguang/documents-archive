/**
 * 认证控制器 - 统一登录代理
 * 修改记录：2026-12-23 改为调用 bjzcc-api，本地仅保留影子用户与 JWT 会话
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const userMgmtDao = require('../database/userMgmtDao');
const unifiedAuth = require('../services/unifiedAuth');
const shadowUser = require('../services/shadowUser');

function formatAuthUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    phone: user.phone || '',
    role: user.roleCode || user.role,
    roleId: user.roleId,
    roleName: user.roleName,
    roleCode: user.roleCode || user.role,
    departmentId: user.departmentId,
    departmentName: user.departmentName,
    status: user.status
  };
}

function isChinaMobile(value) {
  return /^1\d{10}$/.test(String(value || '').trim());
}

function jwtExpiresAt() {
  const raw = String(config.jwtExpiresIn || '3h');
  const m = raw.match(/^(\d+)([smhd])$/i);
  let ms = 3 * 60 * 60 * 1000;
  if (m) {
    const n = Number(m[1]);
    const u = m[2].toLowerCase();
    ms = u === 's' ? n * 1000 : u === 'm' ? n * 60 * 1000 : u === 'h' ? n * 60 * 60 * 1000 : n * 24 * 60 * 60 * 1000;
  }
  return new Date(Date.now() + ms).toISOString();
}

module.exports = {
  /**
   * POST /api/auth/login
   * 账号密码登录（统一用户用户名）
   * Body: { username, password }
   */
  async login(req, res) {
    try {
      const { username, password } = req.body;
      if (!username || !password) {
        return res.status(400).json({ error: '请输入用户名和密码' });
      }

      const account = String(username).trim();
      if (isChinaMobile(account)) {
        return res.status(400).json({ error: '请使用统一用户系统中的用户名登录' });
      }

      const unifiedToken = await unifiedAuth.login(account, password);
      const info = await unifiedAuth.getInfo(unifiedToken, false);
      let profile = null;
      try {
        profile = await unifiedAuth.getProfile(unifiedToken);
      } catch (e) {
        console.warn('[登录] 获取统一用户资料失败:', e.message);
      }

      const user = shadowUser.upsertShadowUser({
        uniUser: info.user,
        roles: info.roles,
        profile
      });
      const roleCode = user.roleCode || user.role || 'user';
      const jti = crypto.randomUUID();

      const token = jwt.sign(
        { userid: user.id, name: user.name, role: roleCode, jti },
        config.jwtSecret,
        { expiresIn: config.jwtExpiresIn }
      );
      shadowUser.saveSession({
        jti,
        userId: user.id,
        unifiedToken,
        expiresAt: jwtExpiresAt()
      });

      res.json({
        token,
        user: formatAuthUser(user)
      });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('登录失败:', error);
      res.status(status === 503 ? 503 : status === 403 ? 403 : status === 400 ? 400 : 401).json({
        error: error.message || '登录失败'
      });
    }
  },

  /**
   * GET /api/auth/userinfo
   * 获取当前登录用户信息
   */
  async userinfo(req, res) {
    try {
      const user = userMgmtDao.getUserWithRelations(req.user.userid);
      if (!user) {
        return res.status(404).json({ error: '用户不存在' });
      }
      if (user.status === 'disabled') {
        return res.status(403).json({ error: '账号已被禁用' });
      }
      res.json(formatAuthUser(user));
    } catch (error) {
      console.error('获取用户信息失败:', error);
      res.status(500).json({ error: '获取用户信息失败' });
    }
  },

  /**
   * PUT /api/auth/change-password
   * 修改密码（转发统一接口）
   * Body: { oldPassword, newPassword }
   */
  async changePassword(req, res) {
    try {
      const { oldPassword, newPassword } = req.body;
      if (!oldPassword || !newPassword) {
        return res.status(400).json({ error: '请输入旧密码和新密码' });
      }
      if (String(newPassword).length < 6) {
        return res.status(400).json({ error: '新密码至少 6 位' });
      }
      if (!req.unifiedToken) {
        return res.status(401).json({ error: '登录已过期，请重新登录' });
      }
      await unifiedAuth.updatePassword(req.unifiedToken, oldPassword, newPassword);
      unifiedAuth.clearCache(req.unifiedToken);
      res.json({ message: '密码修改成功' });
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('修改密码失败:', error);
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: error.message || '修改密码失败' });
    }
  },

  /**
   * POST /api/auth/logout
   * 退出登录：作废本地会话并通知统一接口
   */
  async logout(req, res) {
    try {
      if (req.unifiedToken) {
        await unifiedAuth.logout(req.unifiedToken);
      }
      if (req.user && req.user.jti) {
        shadowUser.deleteSession(req.user.jti);
      }
      res.json({ message: '已退出登录' });
    } catch (error) {
      console.error('退出登录失败:', error);
      res.status(500).json({ error: '退出登录失败' });
    }
  }
};
