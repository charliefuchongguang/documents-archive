/**
 * 项目 ↔ 合同 弱关联
 *
 * 【定位】仅供溯源参考，不是管理依据。三条护栏（改动前务必阅读）：
 *   1. 关联可空、可多选、随时可改；不做任何必填校验，不阻塞归档。
 *   2. 财务、进度、统计一律只读项目自身字段；禁止 JOIN contracts 计算金额。
 *      统计口径以「项目」为最小单元，框架合同被 N 个项目引用属正常情况。
 *   3. 合同侧不做「被哪些项目关联」的管理视图，最多作为参考链接展示。
 *
 * 背景：2026-10-30 曾引入 contract_project_links 作为管理依据，因口径混乱被删除；
 *       2026-12-09 以「弱关联」语义重建，仅用于项目关联可能的框架合同。
 *       项目自己单独签的合同仍作为项目附件上传，不进本表。
 */
const { getDatabase } = require('./init');
const contractDao = require('./contractDao');

let tableEnsured = false;

const LINK_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS project_contract_links (
    project_id TEXT NOT NULL,
    contract_id TEXT NOT NULL,
    created_by TEXT DEFAULT '',
    created_by_name TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, contract_id),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE
  )
`;

function getDb() {
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  db.pragma('foreign_keys = ON');
  if (!tableEnsured) {
    // contracts 表由 contractDao 懒建，先确保其存在再建外键
    contractDao.getDb();
    db.exec(LINK_TABLE_SQL);
    db.exec('CREATE INDEX IF NOT EXISTS idx_pcl_contract ON project_contract_links(contract_id)');
    tableEnsured = true;
  }
  return db;
}

/**
 * 某项目关联的合同摘要（只读溯源信息，不含金额）
 * @param {string} projectId
 * @returns {Array<{ id, name, seqNo, isFramework, isPayment, counterparty, linkedAt }>}
 */
function listByProject(projectId) {
  if (!projectId) return [];
  const db = getDb();
  const rows = db.prepare(`
    SELECT c.id, c.name, c.seq_no, c.is_framework, c.is_payment, c.counterparty, l.created_at
    FROM project_contract_links l
    INNER JOIN contracts c ON c.id = l.contract_id
    WHERE l.project_id = ?
    ORDER BY c.is_framework DESC, c.seq_no ASC, c.name ASC
  `).all(projectId);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    seqNo: Number(r.seq_no) || 0,
    isFramework: !!r.is_framework,
    isPayment: !!r.is_payment,
    counterparty: r.counterparty || '',
    linkedAt: r.created_at
  }));
}

/**
 * 新增关联（幂等：已存在则忽略）
 * @param {string} projectId
 * @param {string} contractId
 * @param {{ userid?: string, name?: string }} [user]
 * @returns {{ ok: boolean, created: boolean }}
 */
function link(projectId, contractId, user = {}) {
  if (!projectId || !contractId) {
    throw Object.assign(new Error('缺少项目或合同 ID'), { status: 400 });
  }
  const db = getDb();
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!project) throw Object.assign(new Error('项目不存在'), { status: 404 });
  const contract = db.prepare('SELECT id FROM contracts WHERE id = ?').get(contractId);
  if (!contract) throw Object.assign(new Error('合同不存在'), { status: 404 });

  const result = db.prepare(`
    INSERT OR IGNORE INTO project_contract_links (project_id, contract_id, created_by, created_by_name)
    VALUES (?, ?, ?, ?)
  `).run(projectId, contractId, user.userid || '', user.name || '');

  return { ok: true, created: result.changes > 0 };
}

/**
 * 解除关联（幂等）
 * @param {string} projectId
 * @param {string} contractId
 * @returns {{ ok: boolean, removed: boolean }}
 */
function unlink(projectId, contractId) {
  if (!projectId || !contractId) {
    throw Object.assign(new Error('缺少项目或合同 ID'), { status: 400 });
  }
  const db = getDb();
  const result = db.prepare(
    'DELETE FROM project_contract_links WHERE project_id = ? AND contract_id = ?'
  ).run(projectId, contractId);
  return { ok: true, removed: result.changes > 0 };
}

/**
 * 某合同被哪些项目引用（仅作参考链接，不得用于统计/管理视图）
 * @param {string} contractId
 * @returns {Array<{ projectId, projectName, projectNo }>}
 */
function listByContract(contractId) {
  if (!contractId) return [];
  const db = getDb();
  return db.prepare(`
    SELECT p.id AS projectId, p.name AS projectName, p.project_no AS projectNo
    FROM project_contract_links l
    INNER JOIN projects p ON p.id = l.project_id
    WHERE l.contract_id = ?
    ORDER BY p.updated_at DESC
  `).all(contractId);
}

module.exports = {
  listByProject,
  link,
  unlink,
  listByContract
};