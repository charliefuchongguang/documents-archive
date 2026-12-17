/**
 * 差旅费报销工具后端（复用归档系统登录态与数据库）
 * - /me、/projects：复用归档用户与归档项目列表
 * - /tasks：报销任务记录（按归档用户隔离）
 * - /records：报销完成 → 写入财务工作台成本流水（差旅费，task_id 幂等）
 * - /ai/chat：DeepSeek 代理（使用归档服务端统一 Key）
 */
const express = require('express');
const fetch = require('node-fetch');
const router = express.Router();
const { getDatabase } = require('../database/init');
const userMgmtDao = require('../database/userMgmtDao');
const dao = require('../database/dao');
const financeService = require('../services/financeService');
const config = require('../config');

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

function currentUserId(req) {
  return req.user?.userid || '';
}

function currentUserName(req) {
  return req.user?.name || '';
}

/* ============ 当前用户 ============ */
router.get('/me', (req, res) => {
  try {
    const userId = currentUserId(req);
    if (!userId) return res.status(401).json({ message: '未登录' });
    const user = userMgmtDao.getUserWithRelations(userId);
    if (!user) return res.status(401).json({ message: '账号不存在' });
    const isAdmin = userMgmtDao.isUserAdmin(userId);
    res.json({
      user: {
        id: user.id,
        nickname: user.name || '',
        name: user.name || '',
        department: user.departmentName || '',
        reimburser: user.name || '',
        role: isAdmin ? 'admin' : 'user',
        isAdmin
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/* ============ 归档项目列表（筛选项目用） ============ */
router.get('/projects', (req, res) => {
  try {
    const db = getDb();
    const q = String(req.query.q || '').trim();
    const params = [];
    let where = '';
    if (q) {
      where = 'WHERE (p.name LIKE ? OR COALESCE(p.project_no, \'\') LIKE ?)';
      const like = `%${q}%`;
      params.push(like, like);
    }
    const rows = db.prepare(`
      SELECT p.id, p.name, p.project_no, p.region, p.status,
             c.name AS category_name
      FROM projects p
      LEFT JOIN project_categories c ON c.id = p.category_id
      ${where}
      ORDER BY p.updated_at DESC, p.created_at DESC
      LIMIT 500
    `).all(...params);
    res.json({
      projects: rows.map((r) => ({
        id: r.id,
        projectNo: r.project_no || '',
        name: r.name || '',
        region: r.region || '',
        status: r.status || '',
        categoryName: r.category_name || ''
      }))
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/* ============ 任务记录（按用户隔离） ============ */
function rowToTask(row) {
  try {
    return JSON.parse(row.data);
  } catch {
    return null;
  }
}

router.get('/tasks', (req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT data FROM reimburse_tasks WHERE user_id = ? ORDER BY generated_at DESC').all(currentUserId(req));
    res.json({ tasks: rows.map(rowToTask).filter(Boolean) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.post('/tasks', (req, res) => {
  try {
    const task = req.body?.task;
    if (!task || typeof task !== 'object' || !task.id) {
      return res.status(400).json({ message: '任务数据无效。' });
    }
    const db = getDb();
    const now = new Date().toISOString();
    const row = db.prepare('SELECT id, user_id FROM reimburse_tasks WHERE id = ?').get(task.id);
    if (row && row.user_id !== currentUserId(req)) {
      return res.status(403).json({ message: '无权修改该任务记录。' });
    }
    db.prepare(`
      INSERT INTO reimburse_tasks (id, user_id, data, generated_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET data = excluded.data, generated_at = excluded.generated_at, updated_at = excluded.updated_at
    `).run(task.id, currentUserId(req), JSON.stringify(task), task.generatedAt || now, now, now);
    res.status(201).json({ task });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.put('/tasks/:id', (req, res) => {
  try {
    const db = getDb();
    const row = db.prepare('SELECT * FROM reimburse_tasks WHERE id = ? AND user_id = ?').get(req.params.id, currentUserId(req));
    if (!row) return res.status(404).json({ message: '任务不存在。' });
    const current = rowToTask(row) || {};
    const patch = req.body?.patch;
    if (!patch || typeof patch !== 'object') {
      return res.status(400).json({ message: '缺少更新内容。' });
    }
    const merged = { ...current, ...patch, id: current.id };
    db.prepare('UPDATE reimburse_tasks SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
      JSON.stringify(merged), new Date().toISOString(), req.params.id, currentUserId(req)
    );
    res.json({ task: merged });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.delete('/tasks/:id', (req, res) => {
  try {
    const db = getDb();
    const info = db.prepare('DELETE FROM reimburse_tasks WHERE id = ? AND user_id = ?').run(req.params.id, currentUserId(req));
    if (!info.changes) return res.status(404).json({ message: '任务不存在。' });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/* ============ 报销完成 → 财务工作台成本流水 ============ */
router.post('/records', (req, res) => {
  try {
    const userId = currentUserId(req);
    const body = req.body || {};
    const taskId = String(body.taskId || '').trim();
    const projectId = String(body.projectId || '').trim();
    const amountYuan = Number(body.amountYuan);
    if (!taskId) return res.status(400).json({ message: '缺少报销任务标识（taskId）' });
    if (!projectId) return res.status(400).json({ message: '请先选择归档项目' });
    if (!Number.isFinite(amountYuan) || amountYuan <= 0) {
      return res.status(400).json({ message: '可计入成本的报销金额无效' });
    }

    const db = getDb();
    // 幂等：同一报销任务只生成一条成本流水
    const existing = db.prepare('SELECT * FROM reimburse_records WHERE task_id = ?').get(taskId);
    if (existing) {
      return res.json({ success: true, already: true, flowId: existing.flow_id, amountCents: existing.amount_cents });
    }

    const project = dao.getProject(projectId);
    if (!project) return res.status(404).json({ message: '所选归档项目不存在' });

    const reason = String(body.reason || '').trim();
    const folderName = String(body.folderName || '').trim();
    const remarkParts = ['差旅费报销'];
    if (reason) remarkParts.push(reason);
    if (folderName) remarkParts.push(folderName);
    const remark = remarkParts.join('：');

    // 元 → 万元（financeService 内部按分取整：amountYuan * 100 分）
    const flow = financeService.createFlow({
      projectId: project.id,
      flowType: 'cost',
      categoryKey: 'travel_fee',
      amountWan: amountYuan / 10000,
      occurDate: financeService.todayStr(),
      remark,
      user: { userid: userId, name: currentUserName(req) }
    });

    db.prepare(`
      INSERT INTO reimburse_records (task_id, project_id, flow_id, amount_cents, created_by, created_by_name)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(taskId, project.id, flow.id, flow.amountCents, userId, currentUserName(req));

    res.status(201).json({ success: true, already: false, flowId: flow.id, amountCents: flow.amountCents, flow });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message || '写入成本记录失败' });
  }
});

/* ============ AI 代理（DeepSeek，使用归档服务端统一 Key） ============ */
const REQUEST_TIMEOUT = 60000;

async function callLlm({ baseUrl, apiKey, model, messages, maxTokens = 2048, temperature = 0.1 }) {
  const url = `${String(baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '')}/v1/chat/completions`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature, stream: false }),
    timeout: REQUEST_TIMEOUT
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!response.ok) {
    const msg = (data && data.error && data.error.message) || `大模型请求失败（${response.status}）`;
    const err = new Error(msg);
    err.status = response.status;
    throw err;
  }
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    const err = new Error('AI 返回内容为空，请重试。');
    err.status = 502;
    throw err;
  }
  return String(content).trim();
}

router.post('/ai/chat', async (req, res) => {
  try {
    const messages = req.body?.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ message: '缺少对话消息。' });
    }
    const apiKey = config.deepseek.apiKey || '';
    if (!apiKey) {
      return res.status(400).json({ message: '服务端尚未配置大模型 API Key。' });
    }
    const baseUrl = config.deepseek.baseUrl || 'https://api.deepseek.com';
    const model = req.body?.model || 'deepseek-chat';
    const maxTokens = req.body?.maxTokens || 2048;
    const temperature = req.body?.temperature ?? 0.1;
    const content = await callLlm({ baseUrl, apiKey, model, messages, maxTokens, temperature });
    res.json({ content });
  } catch (error) {
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502;
    res.status(status).json({ message: error.message || '大模型请求失败。' });
  }
});

module.exports = router;