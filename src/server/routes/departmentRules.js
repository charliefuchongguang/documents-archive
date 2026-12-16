/**
 * 地域/分类 → 部门 规则配置路由 - /api/department-rules
 * 读：所有登录用户（供筛选/展示）；写：仅管理员
 */
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { requireAdmin } = require('../middleware/auth');
const { getDatabase } = require('../database/init');
const departmentRules = require('../utils/departmentRules');
const userMgmtDao = require('../database/userMgmtDao');
const { ALLOWED_REGIONS, PROVINCES } = require('../utils/provinces');

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

router.get('/', (req, res) => {
  try {
    const db = getDb();
    const rules = departmentRules.getRules();
    const departments = userMgmtDao.getDepartments().map((d) => ({
      id: d.id, name: d.name, sortOrder: d.sortOrder
    }));
    let categories = [];
    try {
      categories = db.prepare('SELECT code, name FROM project_categories ORDER BY sort_order').all();
    } catch (e) { categories = []; }
    res.json({
      rules,
      departments,
      categories,
      provinces: PROVINCES,
      companies: departmentRules.COMPANY_OPTIONS
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', requireAdmin, (req, res) => {
  try {
    const db = getDb();
    const scopeType = String(req.body?.scopeType || '').trim();
    const scopeValue = String(req.body?.scopeValue || '').trim();
    const departmentId = String(req.body?.departmentId || '').trim();
    if (!['region', 'category'].includes(scopeType)) {
      return res.status(400).json({ error: '规则类型无效（仅支持 region / category）' });
    }
    if (!scopeValue) return res.status(400).json({ error: '请选择省份或分类' });
    if (scopeType === 'region' && !ALLOWED_REGIONS.has(scopeValue)) {
      return res.status(400).json({ error: '省份名称无效' });
    }
    if (!departmentId || !userMgmtDao.getDepartmentById(departmentId)) {
      return res.status(400).json({ error: '所选部门不存在' });
    }
    const existing = db.prepare(
      'SELECT id FROM department_rules WHERE scope_type = ? AND scope_value = ?'
    ).get(scopeType, scopeValue);
    if (existing) {
      db.prepare(
        "UPDATE department_rules SET department_id = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(departmentId, existing.id);
      return res.json({ success: true, id: existing.id, updated: true });
    }
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO department_rules (id, scope_type, scope_value, department_id) VALUES (?, ?, ?, ?)'
    ).run(id, scopeType, scopeValue, departmentId);
    res.status(201).json({ success: true, id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:id', requireAdmin, (req, res) => {
  try {
    const db = getDb();
    const departmentId = String(req.body?.departmentId || '').trim();
    if (!departmentId || !userMgmtDao.getDepartmentById(departmentId)) {
      return res.status(400).json({ error: '所选部门不存在' });
    }
    const rule = db.prepare('SELECT id FROM department_rules WHERE id = ?').get(req.params.id);
    if (!rule) return res.status(404).json({ error: '规则不存在' });
    db.prepare(
      "UPDATE department_rules SET department_id = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(departmentId, req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', requireAdmin, (req, res) => {
  try {
    const db = getDb();
    const info = db.prepare('DELETE FROM department_rules WHERE id = ?').run(req.params.id);
    if (!info.changes) return res.status(404).json({ error: '规则不存在' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
