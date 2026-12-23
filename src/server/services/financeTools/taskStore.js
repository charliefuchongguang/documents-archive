/**
 * 财务工具历史任务存储（fin_tool_tasks 表，JSON 快照，财务共享可见）与任务文件落盘
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getDatabase } = require('../../database/init');
const { TASK_FILES_DIR } = require('./config');

const SERVER_ROOT = path.join(__dirname, '..', '..');

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

function newId() {
  return crypto.randomBytes(16).toString('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function rowToTask(row) {
  if (!row) return null;
  let data = {};
  try { data = JSON.parse(row.data || '{}'); } catch { data = {}; }
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    data,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedBy: row.updated_by,
    updatedByName: row.updated_by_name,
    updatedAt: row.updated_at
  };
}

function createTask(type, title, data, user) {
  const db = getDb();
  const id = newId();
  const now = nowIso();
  db.prepare(`
    INSERT INTO fin_tool_tasks (id, type, title, data, created_by, created_by_name, created_at, updated_by, updated_by_name, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, type, title || '', JSON.stringify(data || {}),
    user?.id || '', user?.name || user?.username || '', now,
    user?.id || '', user?.name || user?.username || '', now
  );
  return getTask(id);
}

function updateTask(id, data, user, title) {
  const db = getDb();
  const now = nowIso();
  const old = getTask(id);
  if (!old) return null;
  db.prepare(`
    UPDATE fin_tool_tasks
    SET data = ?, title = ?, updated_by = ?, updated_by_name = ?, updated_at = ?
    WHERE id = ?
  `).run(
    JSON.stringify(data || {}),
    title !== undefined ? title : old.title,
    user?.id || old.updatedBy || '',
    user?.name || user?.username || old.updatedByName || '',
    now, id
  );
  return getTask(id);
}

function getTask(id, type) {
  const db = getDb();
  const row = type
    ? db.prepare('SELECT * FROM fin_tool_tasks WHERE id = ? AND type = ?').get(id, type)
    : db.prepare('SELECT * FROM fin_tool_tasks WHERE id = ?').get(id);
  return rowToTask(row);
}

function deleteTask(id, type) {
  const db = getDb();
  const info = type
    ? db.prepare('DELETE FROM fin_tool_tasks WHERE id = ? AND type = ?').run(id, type)
    : db.prepare('DELETE FROM fin_tool_tasks WHERE id = ?').run(id);
  if (info.changes) {
    try { fs.rmSync(path.join(TASK_FILES_DIR, id), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return info.changes > 0;
}

function summarizeTask(task) {
  const d = task.data || {};
  const base = {
    id: task.id,
    type: task.type,
    title: task.title,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    createdByName: task.createdByName || '',
    updatedByName: task.updatedByName || ''
  };
  if (task.type === 'deposit') {
    const rows = d.rows || [];
    const p = d.params || {};
    return {
      ...base,
      summary: {
        projectName: p.projectName || '',
        depositAmount: p.depositAmount || 0,
        manager: p.manager || '',
        bidderCount: (p.bidders || []).length,
        matched: rows.filter((r) => r.status === 'matched').length,
        pending: rows.filter((r) => r.status === 'pending').length,
        unpaid: rows.filter((r) => r.status === 'unpaid').length,
        ignored: rows.filter((r) => r.status === 'ignored').length,
        exported: !!d.lastExportedAt
      }
    };
  }
  if (task.type === 'payment_match') {
    const results = d.results || [];
    return {
      ...base,
      summary: {
        bankSource: d.bankSourceLabel || '',
        ledgerCount: (d.files && d.files.ledger ? Object.keys(d.files.ledger).length : 0),
        total: results.length,
        matched: results.filter((r) => r.status === 'matched').length,
        pending: results.filter((r) => r.status === 'pending').length,
        unmatched: results.filter((r) => r.status === 'unmatched').length,
        confirmed: results.filter((r) => r.isConfirmed).length
      }
    };
  }
  if (task.type === 'reconcile') {
    const stats = d.stats || {};
    return {
      ...base,
      summary: {
        bankSource: d.bankSourceLabel || '',
        minScore: d.minScore,
        totalBank: stats.totalBank || 0,
        totalAccounting: stats.totalAccounting || 0,
        matchedCount: stats.matchedCount || 0,
        unmatchedBankCount: stats.unmatchedBankCount || 0,
        unmatchedAccountingCount: stats.unmatchedAccountingCount || 0
      }
    };
  }
  return base;
}

function listTasks(type, limit = 200) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM fin_tool_tasks WHERE type = ? ORDER BY created_at DESC, id DESC LIMIT ?
  `).all(type, limit);
  return rows.map(rowToTask).map(summarizeTask);
}

/* ==================== 任务文件 ==================== */

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'file'));
  return base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'file';
}

/**
 * 保存任务相关原文件，返回相对 server 根的路径（统一 / 分隔）
 * @param {string} taskId
 * @param {string} subdir 例如 'bank' / 'ledger' / 'accounting'
 * @param {string} originalName
 * @param {Buffer} buffer
 */
function saveTaskFile(taskId, subdir, originalName, buffer) {
  const safeName = sanitizeFilename(originalName);
  const dir = path.join(TASK_FILES_DIR, taskId, subdir || '');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length);
  let candidate = path.join(dir, safeName);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}_${n}${ext}`);
    n += 1;
  }
  fs.writeFileSync(candidate, buffer);
  return path.relative(SERVER_ROOT, candidate).split(path.sep).join('/');
}

function resolveStoredPath(relPath) {
  if (!relPath) return null;
  if (path.isAbsolute(relPath)) return relPath;
  return path.join(SERVER_ROOT, relPath);
}

function readTaskFile(relPath) {
  const abs = resolveStoredPath(relPath);
  if (!abs || !fs.existsSync(abs)) return null;
  return fs.readFileSync(abs);
}

module.exports = {
  SERVER_ROOT,
  newId,
  createTask,
  updateTask,
  getTask,
  deleteTask,
  summarizeTask,
  listTasks,
  saveTaskFile,
  resolveStoredPath,
  readTaskFile
};
