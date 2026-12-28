/**
 * 项目主数据：部门负责人手工维护的覆盖值 + 修改快照
 * - project_master_data：仅保存被部门负责人录入/修改过的字段（覆盖值），未覆盖字段继续来自归档
 * - project_master_snapshots：每次修改保存一份完整主数据快照（版本号递增）
 * 通过懒加载 getDatabase 避免与 init/dao 循环依赖
 */

/** 允许部门负责人修改的主数据字段（白名单）；key 与 merged_data.form_data 保持一致 */
const EDITABLE_FIELDS = [
  { key: 'clientUnit', label: '业主 / 委托单位', type: 'text', unit: '' },
  { key: 'projectManager', label: '项目负责人', type: 'text', unit: '' },
  { key: 'techManager', label: '技术负责人', type: 'text', unit: '' },
  { key: 'totalInvestment', label: '总投资', type: 'number', unit: '万元' },
  { key: 'contractAmount', label: '咨询费/代理费', type: 'number', unit: '万元' },
  { key: 'entrustAmount', label: '委托金额', type: 'number', unit: '万元' },
  { key: 'bidDocumentFee', label: '标书款', type: 'number', unit: '万元' }
];
const EDITABLE_KEYS = EDITABLE_FIELDS.map((f) => f.key);
const EDITABLE_KEY_SET = new Set(EDITABLE_KEYS);

/** 分标段可编辑的主数据字段（按 segmentNo 存储，内部金额口径仍为万元） */
const SEGMENT_EDITABLE_FIELDS = [
  { key: 'winUnit', label: '中标单位', type: 'text', unit: '' },
  { key: 'bidDocumentFee', label: '标书款', type: 'number', unit: '万元' },
  { key: 'contractAmount', label: '咨询费/代理费', type: 'number', unit: '万元' }
];
const SEGMENT_EDITABLE_KEYS = SEGMENT_EDITABLE_FIELDS.map((f) => f.key);
const SEGMENT_EDITABLE_KEY_SET = new Set(SEGMENT_EDITABLE_KEYS);

function getDb() {
  const { getDatabase } = require('./init');
  const db = getDatabase();
  if (!db) throw new Error('数据库未初始化');
  return db;
}

function ensureTables(db) {
  const database = db || getDb();
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_master_data (
      project_id TEXT PRIMARY KEY,
      overrides TEXT NOT NULL DEFAULT '{}',
      segment_overrides TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT,
      updated_by_name TEXT,
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE TABLE IF NOT EXISTS project_master_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      master_json TEXT NOT NULL,
      overrides_json TEXT NOT NULL DEFAULT '{}',
      segment_overrides_json TEXT NOT NULL DEFAULT '{}',
      changed_fields TEXT NOT NULL DEFAULT '[]',
      changed_by TEXT,
      changed_by_name TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE INDEX IF NOT EXISTS idx_project_master_snapshots_project
      ON project_master_snapshots(project_id, version);
  `);
  // 兼容已有表：补充分标段覆盖相关列（已存在时会报错，捕获忽略）
  for (const sql of [
    "ALTER TABLE project_master_data ADD COLUMN segment_overrides TEXT NOT NULL DEFAULT '{}'",
    "ALTER TABLE project_master_snapshots ADD COLUMN segment_overrides_json TEXT NOT NULL DEFAULT '{}'"
  ]) {
    try { database.exec(sql); } catch (e) { /* 列已存在，忽略 */ }
  }
}

function parseJsonObject(text) {
  try {
    const obj = JSON.parse(text || '{}');
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

function sanitizeOverrides(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of EDITABLE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = src[key];
  }
  return out;
}

/**
 * 清洗分标段覆盖值：{ "1": { winUnit, bidDocumentFee, contractAmount } }
 */
function sanitizeSegmentOverrides(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [segKey, value] of Object.entries(src)) {
    const segNo = Number(segKey);
    if (!Number.isInteger(segNo) || segNo <= 0) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const clean = {};
    for (const key of SEGMENT_EDITABLE_KEYS) {
      if (Object.prototype.hasOwnProperty.call(value, key)) clean[key] = value[key];
    }
    if (Object.keys(clean).length) out[String(segNo)] = clean;
  }
  return out;
}

/** 读取某项目的覆盖字段（无记录返回 {}） */
function getOverrides(projectId, db) {
  if (!projectId) return {};
  const database = db || getDb();
  ensureTables(database);
  const row = database.prepare('SELECT overrides FROM project_master_data WHERE project_id = ?').get(projectId);
  return sanitizeOverrides(row ? parseJsonObject(row.overrides) : {});
}

/** 读取某项目的分标段覆盖字段（无记录返回 {}） */
function getSegmentOverrides(projectId, db) {
  if (!projectId) return {};
  const database = db || getDb();
  ensureTables(database);
  const row = database.prepare('SELECT segment_overrides FROM project_master_data WHERE project_id = ?').get(projectId);
  return sanitizeSegmentOverrides(row ? parseJsonObject(row.segment_overrides) : {});
}

/** 读取全部项目的覆盖字段映射：{ projectId: { key: value } } */
function getAllOverrides(db) {
  const database = db || getDb();
  ensureTables(database);
  const rows = database.prepare('SELECT project_id, overrides FROM project_master_data').all();
  const map = {};
  for (const row of rows) {
    const ov = sanitizeOverrides(parseJsonObject(row.overrides));
    if (Object.keys(ov).length) map[row.project_id] = ov;
  }
  return map;
}

/** 保存覆盖字段（整体覆盖），返回带元信息的记录 */
function saveOverrides(projectId, overrides, segmentOverrides, user, db) {
  const database = db || getDb();
  ensureTables(database);
  const clean = sanitizeOverrides(overrides);
  const cleanSegments = sanitizeSegmentOverrides(segmentOverrides);
  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO project_master_data (project_id, overrides, segment_overrides, updated_by, updated_by_name, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      overrides = excluded.overrides,
      segment_overrides = excluded.segment_overrides,
      updated_by = excluded.updated_by,
      updated_by_name = excluded.updated_by_name,
      updated_at = excluded.updated_at
  `).run(
    projectId,
    JSON.stringify(clean),
    JSON.stringify(cleanSegments),
    user?.id || '',
    user?.name || '',
    now
  );
  return {
    projectId,
    overrides: clean,
    segmentOverrides: cleanSegments,
    updatedBy: user?.id || '',
    updatedByName: user?.name || '',
    updatedAt: now
  };
}

function mapSnapshotRow(row, withMaster = true) {
  if (!row) return null;
  const out = {
    id: row.id,
    projectId: row.project_id,
    version: row.version,
    changedFields: (() => {
      try {
        const arr = JSON.parse(row.changed_fields || '[]');
        return Array.isArray(arr) ? arr : [];
      } catch { return []; }
    })(),
    changedBy: row.changed_by || '',
    changedByName: row.changed_by_name || '',
    createdAt: row.created_at
  };
  if (withMaster) {
    out.master = parseJsonObject(row.master_json);
    out.overrides = sanitizeOverrides(parseJsonObject(row.overrides_json));
    out.segmentOverrides = sanitizeSegmentOverrides(parseJsonObject(row.segment_overrides_json));
  }
  return out;
}

/** 新增一条主数据快照（版本号自动递增），返回快照 */
function createSnapshot(projectId, { master, overrides, segmentOverrides, changedFields, user }, db) {
  const database = db || getDb();
  ensureTables(database);
  const row = database.prepare(
    'SELECT COALESCE(MAX(version), 0) AS v FROM project_master_snapshots WHERE project_id = ?'
  ).get(projectId);
  const version = (Number(row && row.v) || 0) + 1;
  const createdAt = new Date().toISOString();
  const info = database.prepare(`
    INSERT INTO project_master_snapshots
      (project_id, version, master_json, overrides_json, segment_overrides_json, changed_fields, changed_by, changed_by_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    projectId,
    version,
    JSON.stringify(master || {}),
    JSON.stringify(sanitizeOverrides(overrides || {})),
    JSON.stringify(sanitizeSegmentOverrides(segmentOverrides || {})),
    JSON.stringify(Array.isArray(changedFields) ? changedFields : []),
    user?.id || '',
    user?.name || '',
    createdAt
  );
  return {
    id: Number(info.lastInsertRowid),
    projectId,
    version,
    master: master || {},
    overrides: sanitizeOverrides(overrides || {}),
    segmentOverrides: sanitizeSegmentOverrides(segmentOverrides || {}),
    changedFields: Array.isArray(changedFields) ? changedFields : [],
    changedBy: user?.id || '',
    changedByName: user?.name || '',
    createdAt
  };
}

/** 某项目的主数据修改快照列表（版本倒序，最新在前） */
function listSnapshots(projectId, { withMaster = true, db } = {}) {
  if (!projectId) return [];
  const database = db || getDb();
  ensureTables(database);
  const rows = database.prepare(
    'SELECT * FROM project_master_snapshots WHERE project_id = ? ORDER BY version DESC, id DESC'
  ).all(projectId);
  return rows.map((r) => mapSnapshotRow(r, withMaster));
}

function getSnapshot(projectId, snapshotId, db) {
  const database = db || getDb();
  ensureTables(database);
  const row = database.prepare(
    'SELECT * FROM project_master_snapshots WHERE project_id = ? AND id = ?'
  ).get(projectId, snapshotId);
  return mapSnapshotRow(row, true);
}

/**
 * 将覆盖字段叠加到 form_data（返回新对象，不修改入参）
 * 被部门负责人修改过的字段强制使用覆盖值，后续归档提取数据不会覆盖它
 */
function applyOverridesToFormData(projectId, formData, db) {
  const base = formData && typeof formData === 'object' && !Array.isArray(formData) ? formData : {};
  const overrides = getOverrides(projectId, db);
  const keys = Object.keys(overrides);
  if (!keys.length) return { ...base };
  const out = { ...base };
  for (const key of keys) out[key] = overrides[key];
  return out;
}

/**
 * 将分标段覆盖值叠加到 segment_form_data（[{name, formData}] 或纯对象数组），返回新数组不修改入参
 */
function applySegmentOverridesToSegmentFormData(segmentOverrides, segmentFormData) {
  if (!Array.isArray(segmentFormData)) return segmentFormData;
  const overrides = segmentOverrides && typeof segmentOverrides === 'object' ? segmentOverrides : {};
  return segmentFormData.map((item, idx) => {
    const ov = overrides[String(idx + 1)];
    if (!ov || typeof ov !== 'object') return item;
    if (item && typeof item === 'object' && item.formData && typeof item.formData === 'object') {
      return { ...item, formData: { ...item.formData, ...ov } };
    }
    if (item && typeof item === 'object') {
      return { ...item, ...ov };
    }
    return item;
  });
}

/** 将某标段的覆盖值叠加到 formData（单标段归档/提交时使用） */
function applySegmentOverridesToFormData(segmentOverrides, formData, segmentNo = 1) {
  const base = formData && typeof formData === 'object' && !Array.isArray(formData) ? formData : {};
  const overrides = segmentOverrides && typeof segmentOverrides === 'object' ? segmentOverrides : {};
  const ov = overrides[String(segmentNo)];
  if (!ov || typeof ov !== 'object') return { ...base };
  return { ...base, ...ov };
}

module.exports = {
  EDITABLE_FIELDS,
  EDITABLE_KEYS,
  EDITABLE_KEY_SET,
  SEGMENT_EDITABLE_FIELDS,
  SEGMENT_EDITABLE_KEYS,
  SEGMENT_EDITABLE_KEY_SET,
  ensureTables,
  getOverrides,
  getSegmentOverrides,
  getAllOverrides,
  saveOverrides,
  createSnapshot,
  listSnapshots,
  getSnapshot,
  applyOverridesToFormData,
  applySegmentOverridesToSegmentFormData,
  applySegmentOverridesToFormData
};
