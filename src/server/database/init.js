/**
 * 数据库初始化模块 - 使用 better-sqlite3 创建/打开数据库并建表
 */
const path = require('path');
let Database;
try {
  Database = require('better-sqlite3');
} catch (e) {
  console.warn('[数据库] better-sqlite3 原生模块加载失败，请确保已安装 Visual Studio 构建工具后运行 npm rebuild better-sqlite3');
  Database = null;
}

const DB_PATH = process.env.ARCHIVE_DB_PATH || path.join(__dirname, 'archive.db');

/** @type {import('better-sqlite3').Database} */
let db = null;

/**
 * 初始化数据库，创建所有表
 * @returns {import('better-sqlite3').Database} 数据库实例
 */
function initDatabase() {
  if (!Database) {
    console.warn('[数据库] 数据库模块不可用，跳过初始化');
    return null;
  }

  try {
    db = new Database(DB_PATH);

    // 启用 WAL 模式，提升并发读写性能
    db.pragma('journal_mode = WAL');

    // 建表 SQL
    const createTables = `
      -- projects = 归档项目（业务主对象）：本公司承接的一个服务包的归档单元
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        short_name TEXT DEFAULT '',
        status TEXT DEFAULT 'draft',
        created_by TEXT,
        created_by_name TEXT,
        updated_by TEXT,
        updated_by_name TEXT,
        department_id TEXT,
        category_id TEXT,
        synced_at TEXT,
        segments TEXT DEFAULT '[]',
        procurement_type TEXT DEFAULT 'G',
        region TEXT DEFAULT '',
        project_no TEXT DEFAULT '',
        review_comment TEXT DEFAULT '',
        reviewed_by TEXT,
        reviewed_by_name TEXT,
        reviewed_at TEXT,
        paper_reviewed_by TEXT,
        paper_reviewed_by_name TEXT,
        paper_reviewed_at TEXT,
        paper_review_comment TEXT DEFAULT '',
        archive_template TEXT DEFAULT '',
        is_legacy INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        doc_type TEXT NOT NULL,
        file_name TEXT,
        md_content TEXT,
        extracted_data TEXT,
        status TEXT DEFAULT 'pending',
        error_msg TEXT,
        local_path TEXT,
        mineru_output_dir TEXT,
        segment_no INTEGER DEFAULT 0,
        content_hash TEXT,
        folder_key TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      CREATE TABLE IF NOT EXISTS merged_data (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL UNIQUE,
        form_data TEXT,
        conflicts TEXT,
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      CREATE TABLE IF NOT EXISTS departments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT DEFAULT '',
        sort_order INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS department_rules (
        id TEXT PRIMARY KEY,
        scope_type TEXT NOT NULL,
        scope_value TEXT NOT NULL,
        department_id TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE(scope_type, scope_value),
        FOREIGN KEY (department_id) REFERENCES departments(id)
      );

      CREATE TABLE IF NOT EXISTS project_categories (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS roles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        code TEXT NOT NULL UNIQUE,
        description TEXT DEFAULT '',
        is_system INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        phone TEXT,
        role TEXT DEFAULT 'user',
        department_id TEXT,
        role_id TEXT,
        status TEXT DEFAULT 'active',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (department_id) REFERENCES departments(id),
        FOREIGN KEY (role_id) REFERENCES roles(id)
      );

      CREATE TABLE IF NOT EXISTS project_no_seq (
        year TEXT NOT NULL,
        current_seq INTEGER DEFAULT 0,
        PRIMARY KEY (year)
      );

      -- 财务流水（项目看板）：只追加不覆盖，冲正走负数条目关联原流水
      CREATE TABLE IF NOT EXISTS finance_flows (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        flow_type TEXT NOT NULL,            -- invoice(开票) / receipt(到账) / cost(成本)
        category_key TEXT NOT NULL,         -- finance_categories.key
        amount_cents INTEGER NOT NULL,      -- 金额（分），1 万元 = 1,000,000 分
        occur_date TEXT NOT NULL,           -- 发生日期 YYYY-MM-DD
        remark TEXT DEFAULT '',
        reversal_of TEXT,                   -- 冲正条目指向原流水 id
        reversed_by TEXT,                   -- 原流水被冲正时指向冲正条目 id
        created_by TEXT,
        created_by_name TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      );

      -- 费用类别字典（可扩展）
      CREATE TABLE IF NOT EXISTS finance_categories (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        flow_types TEXT NOT NULL DEFAULT 'invoice,receipt', -- 适用发生类型 CSV
        summary_scope TEXT NOT NULL DEFAULT 'income',       -- income | cost | single | auto
        sort_order INTEGER DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );

      -- 合同台账上传的合同文件（仅用于提取回款条款与留痕）
      CREATE TABLE IF NOT EXISTS contract_files (
        id TEXT PRIMARY KEY,
        contract_id TEXT,
        file_name TEXT DEFAULT '',
        local_path TEXT DEFAULT '',
        uploaded_by TEXT,
        uploaded_by_name TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      );

      -- 项目看板配置（键值 JSON：节点模板 / 时间推断规则 / 建议关注缓冲天数）
      CREATE TABLE IF NOT EXISTS board_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT DEFAULT (datetime('now'))
      );

      -- 差旅费报销工具：任务记录（按归档用户隔离）
      CREATE TABLE IF NOT EXISTS reimburse_tasks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        data TEXT NOT NULL,
        generated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reimburse_tasks_user ON reimburse_tasks(user_id);

      -- 差旅费报销 → 财务工作台成本流水映射（task_id 幂等，避免重复记账）
      CREATE TABLE IF NOT EXISTS reimburse_records (
        task_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        flow_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        created_by TEXT,
        created_by_name TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS mineru_tasks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        username TEXT,
        file_abs_path TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        file_id TEXT,
        provider TEXT DEFAULT 'local',
        mineru_task_id TEXT,
        queue_status TEXT NOT NULL,
        mineru_status TEXT,
        has_error INTEGER NOT NULL DEFAULT 0,
        remark TEXT,
        result_zip_path TEXT,
        result_dir_path TEXT,
        md_path TEXT,
        content_list_path TEXT,
        document_text TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS project_search_index (
        project_id TEXT PRIMARY KEY,
        project_overview TEXT DEFAULT '',
        tender_type TEXT DEFAULT '',
        project_type TEXT DEFAULT '',
        industry TEXT DEFAULT '',
        road_level TEXT DEFAULT '',
        project_manager TEXT DEFAULT '',
        tech_manager TEXT DEFAULT '',
        entrust_date TEXT,
        entrust_date_end TEXT,
        total_investment REAL,
        mileage_km REAL,
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      CREATE TABLE IF NOT EXISTS project_search_segment (
        project_id TEXT NOT NULL,
        segment_no INTEGER NOT NULL DEFAULT 0,
        win_notice_date TEXT,
        win_amount REAL,
        PRIMARY KEY (project_id, segment_no),
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      -- ============ 财务工具箱（出纳工具） ============
      -- 对账单管理中心：标准化银行流水明细（dedup_key 唯一，重复导入自动忽略）
      CREATE TABLE IF NOT EXISTS fin_statements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        month_key TEXT NOT NULL,
        transaction_time TEXT,
        time_parse_failed INTEGER NOT NULL DEFAULT 0,
        voucher_no TEXT,
        debit_credit TEXT,
        amount_out REAL,
        amount_in REAL,
        counterparty_acct TEXT,
        counterparty_bank_no TEXT,
        counterparty TEXT,
        counterparty_bank_name TEXT,
        purpose TEXT,
        abstract TEXT,
        remarks TEXT,
        balance REAL,
        balance_raw TEXT,
        source_file TEXT NOT NULL,
        source_row INTEGER NOT NULL,
        source_sheet TEXT,
        batch_id INTEGER NOT NULL,
        dedup_key TEXT NOT NULL UNIQUE,
        imported_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS fin_import_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_file TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        total_rows INTEGER NOT NULL DEFAULT 0,
        inserted INTEGER NOT NULL DEFAULT 0,
        skipped_duplicate INTEGER NOT NULL DEFAULT 0,
        time_parse_failed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'success',
        per_month TEXT
      );

      -- 财务工具历史任务（保证金查询 / 回款关联 / 银行回单核对），JSON 快照，财务共享可见
      CREATE TABLE IF NOT EXISTS fin_tool_tasks (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        data TEXT NOT NULL,
        created_by TEXT,
        created_by_name TEXT,
        created_at TEXT NOT NULL,
        updated_by TEXT,
        updated_by_name TEXT,
        updated_at TEXT NOT NULL
      );
    `;

    db.exec(createTables);

    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_fin_statements_month_time ON fin_statements(month_key, transaction_time)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_fin_statements_time ON fin_statements(transaction_time)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_fin_statements_source ON fin_statements(source_file)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_fin_statements_batch ON fin_statements(batch_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_fin_tool_tasks_type ON fin_tool_tasks(type, created_at)');
    } catch (e) { /* 忽略 */ }

    // MinerU 全局任务表索引（对齐 hegui mineru_tasks）
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_mineru_tasks_queue ON mineru_tasks(queue_status, created_at)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_mineru_tasks_user_hash ON mineru_tasks(user_id, content_hash)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_mineru_tasks_mineru_id ON mineru_tasks(mineru_task_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_mineru_tasks_file_id ON mineru_tasks(file_id)');
    } catch (e) { /* 忽略 */ }

    // 为已有表添加新列（列已存在时会报错，捕获忽略）
    const alterStatements = [
      'ALTER TABLE projects ADD COLUMN segments TEXT DEFAULT \'[]\'',
      'ALTER TABLE projects ADD COLUMN procurement_type TEXT DEFAULT \'F\'',
      'ALTER TABLE projects ADD COLUMN region TEXT DEFAULT \'\'',
      'ALTER TABLE files ADD COLUMN segment_no INTEGER DEFAULT 0',
      'ALTER TABLE users ADD COLUMN department_id TEXT',
      'ALTER TABLE users ADD COLUMN role_id TEXT',
      'ALTER TABLE users ADD COLUMN status TEXT DEFAULT \'active\'',
      'ALTER TABLE users ADD COLUMN updated_at TEXT',
      'ALTER TABLE users ADD COLUMN phone TEXT',
      'ALTER TABLE projects ADD COLUMN updated_by TEXT',
      'ALTER TABLE projects ADD COLUMN updated_by_name TEXT',
      'ALTER TABLE projects ADD COLUMN department_id TEXT',
      'ALTER TABLE projects ADD COLUMN category_id TEXT',
      'ALTER TABLE files ADD COLUMN mineru_output_dir TEXT',
      'ALTER TABLE files ADD COLUMN content_hash TEXT',
      'ALTER TABLE files ADD COLUMN local_path TEXT',
      "ALTER TABLE mineru_tasks ADD COLUMN provider TEXT DEFAULT 'local'",
      'ALTER TABLE projects ADD COLUMN review_comment TEXT DEFAULT \'\'',
      'ALTER TABLE projects ADD COLUMN reviewed_by TEXT',
      'ALTER TABLE projects ADD COLUMN reviewed_by_name TEXT',
      'ALTER TABLE projects ADD COLUMN reviewed_at TEXT',
      'ALTER TABLE projects ADD COLUMN paper_reviewed_by TEXT',
      'ALTER TABLE projects ADD COLUMN paper_reviewed_by_name TEXT',
      'ALTER TABLE projects ADD COLUMN paper_reviewed_at TEXT',
      'ALTER TABLE projects ADD COLUMN paper_review_comment TEXT DEFAULT \'\'',
      'ALTER TABLE projects ADD COLUMN archive_template TEXT DEFAULT \'\'',
      'ALTER TABLE projects ADD COLUMN project_no TEXT DEFAULT \'\'',
      'ALTER TABLE projects ADD COLUMN is_legacy INTEGER DEFAULT 0',
      'ALTER TABLE projects ADD COLUMN short_name TEXT DEFAULT \'\'',
      'ALTER TABLE merged_data ADD COLUMN segment_form_data TEXT',
      'ALTER TABLE files ADD COLUMN has_paper INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE files ADD COLUMN paper_reviewed INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE files ADD COLUMN folder_key TEXT DEFAULT \'\'',
      // 修改记录：2026-12-23 统一登录影子用户字段
      'ALTER TABLE users ADD COLUMN unified_user_id TEXT',
      'ALTER TABLE users ADD COLUMN unified_dept_id INTEGER'
    ];
    for (const sql of alterStatements) {
      try { db.exec(sql); } catch (e) { /* 列已存在，忽略 */ }
    }
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_files_dedup ON files(project_id, doc_type, segment_no, file_name)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_files_content_hash ON files(project_id, doc_type, segment_no, content_hash)');
      // 手机号唯一（允许多个 NULL）
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone)');
    } catch (e) { /* 忽略 */ }
    // 归档项目全称/简称全局唯一（历史重复数据保留不动；存在重复时索引创建失败不会阻塞启动，应用层校验仍生效）
    try {
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_name_unique ON projects(name)');
    } catch (e) {
      console.warn('[init] 项目全称存在历史重复或唯一索引创建失败，已跳过全称唯一索引:', e.message);
    }
    try {
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_short_name_unique ON projects(short_name) WHERE short_name <> ''");
    } catch (e) {
      console.warn('[init] 项目简称存在历史重复或唯一索引创建失败，已跳过简称唯一索引:', e.message);
    }
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_psi_seg_win_date ON project_search_segment(win_notice_date)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_psi_seg_win_amount ON project_search_segment(win_amount)');
    } catch (e) { /* 忽略 */ }
    try {
      db.exec("UPDATE users SET updated_at = datetime('now') WHERE updated_at IS NULL");
    } catch (e) { /* 忽略 */ }

    // 种子数据：默认部门与角色
    migrateUserManagementData(db);

    // 项目创建者归属迁移
    migrateProjectCreatorData(db);

    // 项目所属部门迁移
    migrateProjectDepartmentData(db);

    // 项目业务分类（招标/咨询/造价）种子与旧数据回填
    migrateProjectCategoryData(db);

    // 服务类型展示名对齐线框：招标代理 / 造价咨询 / 咨询
    migrateProjectCategoryNaming(db);

    // 部门种子 + 地域/分类→部门规则 + 项目部门回填
    migrateDepartmentRulesData(db);

    // 修改记录：2026-12-23 统一登录：会话表 + 业务部门与规则对齐
    migrateUnifiedAuthSchema(db);

    // 项目主数据（部门负责人覆盖值 + 修改快照）
    try { require('./projectMasterDao').ensureTables(db); } catch (e) { /* 忽略 */ }

    // 费用类别字典种子（财务流水）
    migrateFinanceSeed(db);

    // 项目看板配置种子（节点模板 / 时间推断规则 / 提示缓冲）
    migrateBoardSettingsSeed(db);

    // 清理历史 NAS 遗留字段（已弃用 NAS 存储）
    migrateDropLegacyNasColumns(db);

    // 撤除「工程项目」模块，改为项目↔框架合同弱关联
    migrateDropMasterProjects(db);

    // 查询辅助表：确保存在并全量回填（可重复执行）
    migrateProjectSearchIndex(db);

    console.log('[数据库] 初始化完成，数据库路径:', DB_PATH);

    return db;
  } catch (err) {
    console.warn('[数据库] 数据库初始化失败:', err.message);
    console.warn('[数据库] 请确保已安装 Visual Studio 构建工具后运行: npm rebuild better-sqlite3');
    db = null;
    return null;
  }
}

/**
 * 用户管理模块数据迁移与种子数据
 * @param {import('better-sqlite3').Database} db
 */
function migrateUserManagementData(db) {
  const crypto = require('crypto');
  const bcrypt = require('bcryptjs');

  // 默认部门
  let defaultDept = db.prepare("SELECT id FROM departments WHERE name = '默认部门'").get();
  if (!defaultDept) {
    const deptId = crypto.randomUUID();
    db.prepare('INSERT INTO departments (id, name, description, sort_order) VALUES (?, ?, ?, ?)').run(
      deptId, '默认部门', '系统默认部门', 0
    );
    defaultDept = { id: deptId };
    console.log('[数据库] 已创建默认部门');
  }

  // 预置角色
  const roleSeeds = [
    { code: 'admin', name: '管理员', description: '系统管理员', isSystem: 1 },
    { code: 'user', name: '普通用户', description: '普通业务用户', isSystem: 1 },
    { code: 'finance', name: '财务', description: '项目看板全部只读 + 财务工作台流水录入', isSystem: 1 },
    { code: 'dept_head', name: '部门长', description: '仅本部门（按地域/分类规则推导）项目可见', isSystem: 1 },
    { code: 'dept_manager', name: '部门负责人', description: '本部门项目可见，可修改本部门项目主数据', isSystem: 1 },
    { code: 'exec', name: '公司领导', description: '全公司项目只读', isSystem: 1 }
  ];
  const roleIds = {};
  for (const seed of roleSeeds) {
    let row = db.prepare('SELECT id FROM roles WHERE code = ?').get(seed.code);
    if (!row) {
      const roleId = crypto.randomUUID();
      db.prepare('INSERT INTO roles (id, name, code, description, is_system) VALUES (?, ?, ?, ?, ?)').run(
        roleId, seed.name, seed.code, seed.description, seed.isSystem
      );
      roleIds[seed.code] = roleId;
    } else {
      roleIds[seed.code] = row.id;
    }
  }

  // 回填已有用户的 department_id / role_id / status
  const users = db.prepare('SELECT id, role, department_id, role_id FROM users').all();
  for (const user of users) {
    const updates = [];
    const params = [];
    if (!user.department_id) {
      updates.push('department_id = ?');
      params.push(defaultDept.id);
    }
    if (!user.role_id) {
      const code = user.role === 'admin' ? 'admin' : 'user';
      updates.push('role_id = ?');
      params.push(roleIds[code]);
    }
    if (updates.length > 0) {
      params.push(user.id);
      db.prepare(`UPDATE users SET ${updates.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...params);
    }
  }

  // 同步 users.role 字段与 roles.code 保持一致
  db.prepare(`
    UPDATE users SET role = (
      SELECT code FROM roles WHERE roles.id = users.role_id
    ), updated_at = datetime('now')
    WHERE role_id IS NOT NULL
  `).run();

  // 检查是否存在管理员，没有则创建默认管理员
  const adminRoleId = roleIds.admin;
  const adminExists = db.prepare("SELECT id FROM users WHERE role_id = ?").get(adminRoleId);
  if (!adminExists) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare(`
      INSERT INTO users (id, username, password_hash, name, role, department_id, role_id, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(), 'admin', hash, '管理员', 'admin', defaultDept.id, adminRoleId, 'active'
    );
    console.log('[数据库] 已创建默认管理员账号: admin / admin123');
  }
}

/**
 * 项目归属迁移：
 * - 将 creator_user_id 合并到 created_by 后删除该列
 * - 无归属项目归 admin
 * - 回填 updated_by / updated_by_name（默认等于创建者）
 * @param {import('better-sqlite3').Database} db
 */
function migrateProjectCreatorData(db) {
  const cols = db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
  const hasCreatorUserId = cols.includes('creator_user_id');
  const hasUpdatedBy = cols.includes('updated_by');

  // 若仍有 creator_user_id：优先用其回填 created_by
  if (hasCreatorUserId) {
    db.prepare(`
      UPDATE projects SET created_by = creator_user_id
      WHERE creator_user_id IS NOT NULL
        AND creator_user_id IN (SELECT id FROM users)
        AND (created_by IS NULL OR created_by = '' OR created_by = 'unknown' OR created_by != creator_user_id)
    `).run();
  }

  // 无归属项目（NULL / unknown / 无效用户）归 admin
  const admin = db.prepare(`
    SELECT u.id, u.name FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE r.code = 'admin'
    LIMIT 1
  `).get();

  if (admin) {
    db.prepare(`
      UPDATE projects SET created_by = ?, created_by_name = COALESCE(NULLIF(created_by_name, ''), ?)
      WHERE created_by IS NULL
        OR created_by = ''
        OR created_by = 'unknown'
        OR created_by NOT IN (SELECT id FROM users)
    `).run(admin.id, admin.name || '管理员');
  }

  // 初始化最后更新者：缺省等于创建者
  if (hasUpdatedBy) {
    db.prepare(`
      UPDATE projects
      SET updated_by = created_by,
          updated_by_name = COALESCE(NULLIF(updated_by_name, ''), created_by_name, '')
      WHERE updated_by IS NULL OR updated_by = ''
    `).run();
  }

  // 删除冗余列 creator_user_id（SQLite 3.35+）
  if (hasCreatorUserId) {
    try {
      db.exec('DROP INDEX IF EXISTS idx_projects_creator_user_id');
    } catch (e) { /* 忽略 */ }
    try {
      db.exec('ALTER TABLE projects DROP COLUMN creator_user_id');
      console.log('[数据库] 已删除 projects.creator_user_id 列');
    } catch (e) {
      console.warn('[数据库] 删除 creator_user_id 失败:', e.message);
    }
  }

  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_created_by ON projects(created_by)');
  } catch (e) { /* 忽略 */ }
}

/**
 * 清理历史 NAS 遗留字段（已移除 NAS 存储，全部改为本地磁盘）
 * - files.nas_path
 * - project_categories.nas_folder（NOT NULL，旧库带列时无法再插入种子，需一并删除）
 * SQLite 3.35+ 支持 DROP COLUMN；不支持时静默跳过，旧列保留但不影响业务。
 * @param {import('better-sqlite3').Database} db
 */
function migrateDropLegacyNasColumns(db) {
  const colsOf = (table) => {
    try {
      return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    } catch (e) {
      return new Set();
    }
  };

  if (colsOf('files').has('nas_path')) {
    try {
      db.exec('ALTER TABLE files DROP COLUMN nas_path');
      console.log('[数据库] 已删除 files.nas_path 列');
    } catch (e) {
      console.warn('[数据库] 删除 files.nas_path 失败（可忽略）:', e.message);
    }
  }

  if (colsOf('project_categories').has('nas_folder')) {
    try {
      db.exec('ALTER TABLE project_categories DROP COLUMN nas_folder');
      console.log('[数据库] 已删除 project_categories.nas_folder 列');
    } catch (e) {
      console.warn('[数据库] 删除 project_categories.nas_folder 失败（可忽略）:', e.message);
    }
  }
}

/**
 * 撤除「工程项目」模块（2026-12-09）
 * 该概念用户理解困难，改为「项目 ↔ 框架合同」弱关联，相关表与列一并清理。
 * SQLite 3.35+ 支持 DROP COLUMN；不支持时静默跳过，旧列保留但不再读写。
 * @param {import('better-sqlite3').Database} db
 */
function migrateDropMasterProjects(db) {
  const colsOf = (table) => {
    try {
      return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    } catch (e) {
      return new Set();
    }
  };
  const dropColumn = (table, column) => {
    if (!colsOf(table).has(column)) return;
    try {
      db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      console.log(`[数据库] 已删除 ${table}.${column} 列`);
    } catch (e) {
      console.warn(`[数据库] 删除 ${table}.${column} 失败（可忽略）:`, e.message);
    }
  };

  // 先删索引，避免 DROP COLUMN 因索引引用而失败
  for (const idx of ['idx_projects_master', 'idx_psi_master']) {
    try { db.exec(`DROP INDEX IF EXISTS ${idx}`); } catch (e) { /* 忽略 */ }
  }

  dropColumn('projects', 'master_project_id');
  dropColumn('projects', 'seq_in_project');
  dropColumn('projects', 'owner_name_snapshot');
  dropColumn('project_search_index', 'master_project_id');

  for (const table of ['master_projects', 'master_project_no_seq']) {
    try {
      db.exec(`DROP TABLE IF EXISTS ${table}`);
      console.log(`[数据库] 已删除 ${table} 表`);
    } catch (e) {
      console.warn(`[数据库] 删除 ${table} 失败（可忽略）:`, e.message);
    }
  }
}

/**
 * 部门种子 + 地域/分类 → 部门规则种子 + 现有项目部门回填
 * 规则表由管理员在后台维护；每次启动幂等执行
 * @param {import('better-sqlite3').Database} db
 */
function migrateDepartmentRulesData(db) {
  const crypto = require('crypto');
  let rulesMeta;
  try {
    rulesMeta = require('../utils/departmentRules');
  } catch (e) {
    console.warn('[数据库] 部门规则模块加载失败:', e.message);
    return;
  }
  const { DEPARTMENT_SEEDS, REGION_RULE_SEEDS, CATEGORY_RULE_SEEDS } = rulesMeta;

  // 1. 部门种子（同名优先复用已有 id）
  const deptIdMap = {};
  for (const seed of DEPARTMENT_SEEDS) {
    const byId = db.prepare('SELECT id FROM departments WHERE id = ?').get(seed.id);
    if (byId) { deptIdMap[seed.id] = byId.id; continue; }
    const byName = db.prepare('SELECT id FROM departments WHERE name = ?').get(seed.name);
    if (byName) { deptIdMap[seed.id] = byName.id; continue; }
    try {
      db.prepare('INSERT INTO departments (id, name, description, sort_order) VALUES (?, ?, ?, ?)').run(
        seed.id, seed.name, seed.description || '', seed.sortOrder || 0
      );
      deptIdMap[seed.id] = seed.id;
    } catch (e) {
      const fallback = db.prepare('SELECT id FROM departments WHERE name = ?').get(seed.name);
      deptIdMap[seed.id] = fallback?.id || seed.id;
    }
  }

  // 2. 规则种子（已存在不覆盖，管理员改动保留）
  const insertRule = db.prepare(`
    INSERT OR IGNORE INTO department_rules (id, scope_type, scope_value, department_id)
    VALUES (?, ?, ?, ?)
  `);
  for (const seed of REGION_RULE_SEEDS) {
    const deptId = deptIdMap[seed.departmentId] || seed.departmentId;
    insertRule.run(crypto.randomUUID(), 'region', seed.province, deptId);
  }
  for (const seed of CATEGORY_RULE_SEEDS) {
    const deptId = deptIdMap[seed.departmentId] || seed.departmentId;
    insertRule.run(crypto.randomUUID(), 'category', seed.categoryCode, deptId);
  }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_department_rules_dept ON department_rules(department_id)');
  } catch (e) { /* 忽略 */ }

  // 3. 现有项目部门回填（按规则推导；未命中规则的保持原值）
  try {
    const rules = db.prepare('SELECT scope_type, scope_value, department_id FROM department_rules').all();
    const catMap = new Map(rules.filter((r) => r.scope_type === 'category').map((r) => [r.scope_value, r.department_id]));
    const regMap = new Map(rules.filter((r) => r.scope_type === 'region').map((r) => [r.scope_value, r.department_id]));
    const projects = db.prepare(`
      SELECT p.id, p.region, c.code AS category_code
      FROM projects p
      LEFT JOIN project_categories c ON c.id = p.category_id
    `).all();
    const upd = db.prepare('UPDATE projects SET department_id = ? WHERE id = ?');
    const tx = db.transaction(() => {
      for (const p of projects) {
        const code = p.category_code || '';
        let deptId = null;
        if (code && catMap.has(code)) deptId = catMap.get(code);
        else if (p.region && regMap.has(p.region)) deptId = regMap.get(p.region);
        if (deptId) upd.run(deptId, p.id);
      }
    });
    tx();
  } catch (e) {
    console.warn('[数据库] 项目部门规则回填失败:', e.message);
  }
}

/**
 * 统一登录配套：会话表、影子字段索引、业务部门与地域规则对齐
 * 修改记录：2026-12-23
 * @param {import('better-sqlite3').Database} db
 */
function migrateUnifiedAuthSchema(db) {
  const crypto = require('crypto');
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      jti TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      unified_token TEXT NOT NULL,
      expires_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  try {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_unified_user_id ON users(unified_user_id)');
  } catch (e) { /* 忽略 */ }

  const deptSeeds = [
    { name: '公司领导', sortOrder: 5 },
    { name: '中交建设', sortOrder: 6 },
    { name: '中交咨询', sortOrder: 7 },
    { name: '总办', sortOrder: 8 },
    { name: '业务一部', sortOrder: 12 },
    { name: '业务二部', sortOrder: 13 },
    { name: '业务三部', sortOrder: 14 },
    { name: '业务四部', sortOrder: 15 },
    { name: '业务五部', sortOrder: 16 },
    { name: '造价部', sortOrder: 17 },
    { name: '平台部', sortOrder: 18 }
  ];
  for (const seed of deptSeeds) {
    const row = db.prepare('SELECT id FROM departments WHERE name = ?').get(seed.name);
    if (!row) {
      db.prepare('INSERT INTO departments (id, name, description, sort_order) VALUES (?, ?, ?, ?)').run(
        crypto.randomUUID(), seed.name, '统一用户部门同步', seed.sortOrder
      );
    }
  }

  // 历史规则指向「一部」等种子部门，用户实际在「业务一部」；对齐后普通用户才能看到本部门项目
  const aliasPairs = [
    ['一部', '业务一部'],
    ['二部', '业务二部'],
    ['三部', '业务三部'],
    ['四部', '业务四部']
  ];
  for (const [fromName, toName] of aliasPairs) {
    const from = db.prepare('SELECT id FROM departments WHERE name = ?').get(fromName);
    const to = db.prepare('SELECT id FROM departments WHERE name = ?').get(toName);
    if (!from || !to || from.id === to.id) continue;
    db.prepare('UPDATE department_rules SET department_id = ?, updated_at = datetime(\'now\') WHERE department_id = ?')
      .run(to.id, from.id);
    db.prepare('UPDATE projects SET department_id = ? WHERE department_id = ?').run(to.id, from.id);
    try {
      db.prepare('UPDATE contracts SET department_id = ? WHERE department_id = ?').run(to.id, from.id);
    } catch (e) { /* 合同表可能尚未建立 */ }
  }
}

/**
 * 项目看板配置种子
 * - node_templates：招标代理 7 节点（可改展示名/责任人）；造价、咨询留空待业务确认
 * - time_rules：节点时间推断规则（可配置）
 * - watch_buffer_days：「建议关注」缓冲天数（超过预期日期 N 天才提示）
 * @param {import('better-sqlite3').Database} db
 */
function migrateBoardSettingsSeed(db) {
  const nodeTemplates = {
    tender: [
      { key: 'apply_no', label: '申请项目编号', owner: '' },
      { key: 'preparation', label: '前期工作', owner: '' },
      { key: 'announce', label: '发公告', owner: '' },
      { key: 'bid_open', label: '开标 / 评标', owner: '' },
      { key: 'candidate_public', label: '中标候选人公示', owner: '' },
      { key: 'win_notice', label: '中标通知书', owner: '' },
      { key: 'payment', label: '回款', owner: '' }
    ],
    cost: [],
    consult: []
  };
  const timeRules = [
    { id: 'rule_announce_bid_open', from: 'announce', to: 'bid_open', days: 20, enabled: true },
    { id: 'rule_bid_open_public', from: 'bid_open', to: 'candidate_public', days: 3, enabled: true },
    { id: 'rule_public_win_notice', from: 'candidate_public', to: 'win_notice', days: 5, enabled: true },
    { id: 'rule_win_notice_payment', from: 'win_notice', to: 'payment', days: 30, enabled: true }
  ];
  const insert = db.prepare("INSERT OR IGNORE INTO board_settings (key, value) VALUES (?, ?)");
  try {
    insert.run('board.node_templates', JSON.stringify(nodeTemplates));
    insert.run('board.time_rules', JSON.stringify(timeRules));
    insert.run('board.watch_buffer_days', '0');
  } catch (e) { /* 忽略 */ }
}

/**
 * 费用类别字典种子（成本类只保留“成本”，不再细分专家费/差旅费等）
 * @param {import('better-sqlite3').Database} db
 */
function migrateFinanceSeed(db) {
  const seeds = [
    { key: 'bid_doc_fee', name: '标书款', flowTypes: 'invoice,receipt', scope: 'income', sort: 10 },
    { key: 'agency_fee', name: '代理费', flowTypes: 'invoice,receipt', scope: 'income', sort: 20 },
    { key: 'deposit', name: '保证金', flowTypes: 'invoice,receipt,refund', scope: 'single', sort: 30 },
    { key: 'cost', name: '成本', flowTypes: 'cost', scope: 'cost', sort: 40 },
    { key: 'other', name: '其他', flowTypes: 'invoice,receipt', scope: 'auto', sort: 60 }
  ];
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO finance_categories (key, name, flow_types, summary_scope, sort_order)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const s of seeds) {
    try { stmt.run(s.key, s.name, s.flowTypes, s.scope, s.sort); } catch (e) { /* 忽略 */ }
  }
  // 成本类别简化迁移：历史成本流水统一归入“成本”，去掉其他类别的成本细分能力
  try {
    db.prepare("UPDATE finance_flows SET category_key = 'cost' WHERE flow_type = 'cost' AND category_key <> 'cost'").run();
    db.prepare("DELETE FROM finance_categories WHERE key IN ('expert_fee', 'travel_fee')").run();
    const rows = db.prepare("SELECT key, flow_types FROM finance_categories WHERE key <> 'cost'").all();
    const updateFlowTypes = db.prepare('UPDATE finance_categories SET flow_types = ? WHERE key = ?');
    const disableCategory = db.prepare('UPDATE finance_categories SET enabled = 0 WHERE key = ?');
    for (const row of rows) {
      const types = String(row.flow_types || '')
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t && t !== 'cost');
      if (types.length > 0) updateFlowTypes.run(types.join(','), row.key);
      else disableCategory.run(row.key);
    }
  } catch (e) { /* 忽略 */ }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_finance_flows_project ON finance_flows(project_id, occur_date)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_finance_flows_date ON finance_flows(occur_date)');
  } catch (e) { /* 忽略 */ }
}

/**
 * 服务类型展示名对齐：招标代理 / 造价咨询 / 咨询
 * 只改 name 与 sort_order
 * @param {import('better-sqlite3').Database} db
 */
function migrateProjectCategoryNaming(db) {
  const seeds = [
    { id: 'cat_tender', name: '招标代理', sortOrder: 1 },
    { id: 'cat_cost', name: '造价咨询', sortOrder: 2 },
    { id: 'cat_consult', name: '咨询', sortOrder: 3 }
  ];
  const stmt = db.prepare(`
    UPDATE project_categories
    SET name = ?, sort_order = ?, updated_at = datetime('now')
    WHERE id = ?
  `);
  for (const seed of seeds) {
    try { stmt.run(seed.name, seed.sortOrder, seed.id); } catch (e) { /* 忽略 */ }
  }
}

/**
 * 项目所属部门迁移：从创建者部门回填 projects.department_id
 * @param {import('better-sqlite3').Database} db
 */
function migrateProjectDepartmentData(db) {
  const cols = db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
  if (!cols.includes('department_id')) return;

  // 按创建者当前部门回填
  db.prepare(`
    UPDATE projects
    SET department_id = (
      SELECT u.department_id FROM users u WHERE u.id = projects.created_by
    )
    WHERE (department_id IS NULL OR department_id = '')
      AND created_by IN (SELECT id FROM users WHERE department_id IS NOT NULL AND department_id != '')
  `).run();

  // 仍无部门：挂到默认部门或排序最前的部门
  let fallbackDept = db.prepare("SELECT id FROM departments WHERE name = '默认部门'").get();
  if (!fallbackDept) {
    fallbackDept = db.prepare('SELECT id FROM departments ORDER BY sort_order, created_at LIMIT 1').get();
  }

  if (fallbackDept) {
    db.prepare(`
      UPDATE projects
      SET department_id = ?
      WHERE department_id IS NULL OR department_id = ''
        OR department_id NOT IN (SELECT id FROM departments)
    `).run(fallbackDept.id);
  }

  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_department_id ON projects(department_id)');
  } catch (e) { /* 忽略 */ }
}

/** 招标分类固定 id（旧项目默认回填） */
const CATEGORY_TENDER_ID = 'cat_tender';

/**
 * 项目业务分类种子与旧数据回填
 * @param {import('better-sqlite3').Database} db
 */
function migrateProjectCategoryData(db) {
  const categorySeeds = [
    { id: 'cat_tender', code: 'tender', name: '招标', sortOrder: 1 },
    { id: 'cat_consult', code: 'consult', name: '咨询', sortOrder: 2 },
    { id: 'cat_cost', code: 'cost', name: '造价', sortOrder: 3 }
  ];

  // 旧库仍保留 nas_folder 列（历史遗留），新库已删除该列；按实际列缺失情况兼容写入
  const categoryCols = db.prepare('PRAGMA table_info(project_categories)').all().map((c) => c.name);
  const insertStmt = categoryCols.includes('nas_folder')
    ? db.prepare(`
        INSERT OR IGNORE INTO project_categories (id, code, name, nas_folder, sort_order)
        VALUES (?, ?, ?, ?, ?)
      `)
    : db.prepare(`
        INSERT OR IGNORE INTO project_categories (id, code, name, sort_order)
        VALUES (?, ?, ?, ?)
      `);
  for (const seed of categorySeeds) {
    if (categoryCols.includes('nas_folder')) {
      insertStmt.run(seed.id, seed.code, seed.name, '', seed.sortOrder);
    } else {
      insertStmt.run(seed.id, seed.code, seed.name, seed.sortOrder);
    }
  }

  const cols = db.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
  if (!cols.includes('category_id')) return;

  db.prepare(`
    UPDATE projects
    SET category_id = ?
    WHERE category_id IS NULL OR category_id = ''
      OR category_id NOT IN (SELECT id FROM project_categories)
  `).run(CATEGORY_TENDER_ID);

  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_projects_category ON projects(category_id)');
  } catch (e) { /* 忽略 */ }
}

/**
 * 查询辅助表建表（兼容旧库）并全量回填
 * @param {import('better-sqlite3').Database} database
 */
function migrateProjectSearchIndex(database) {
  try {
    const psi = require('./projectSearchIndex');
    psi.ensureSearchIndexTables(database);
    // 临时注入：rebuild 使用 init 传入的 db（此时 dao.getDb 可能尚未就绪）
    // ensure + 全量重建通过 set 当前 db：直接在此处执行清空与写入更稳妥
    const countRow = database.prepare('SELECT COUNT(*) AS c FROM project_search_index').get();
    const mergedCount = database.prepare('SELECT COUNT(*) AS c FROM merged_data').get();
    // 索引为空或与 merged 数量明显脱节时全量重建
    if (!countRow || Number(countRow.c) === 0 || (mergedCount && Number(mergedCount.c) > Number(countRow.c))) {
      // 使用模块全量重建（依赖 getDb）；init 阶段先手动跑一遍
      database.exec('DELETE FROM project_search_segment');
      database.exec('DELETE FROM project_search_index');
      const rows = database.prepare(`
        SELECT m.project_id, m.form_data, m.segment_form_data
        FROM merged_data m
        INNER JOIN projects p ON p.id = m.project_id
      `).all();
      for (const row of rows) {
        let formData = {};
        let segmentFormData = null;
        try {
          formData = typeof row.form_data === 'string' ? JSON.parse(row.form_data || '{}') : (row.form_data || {});
        } catch {
          formData = {};
        }
        try {
          segmentFormData = typeof row.segment_form_data === 'string'
            ? JSON.parse(row.segment_form_data || 'null')
            : row.segment_form_data;
        } catch {
          segmentFormData = null;
        }
        // 复用 write 逻辑：临时暴露或内联调用 rebuild 单条
        // 通过设置模块内 getDb 不可行；改为导出 write helper
        psi._writeForDb(database, row.project_id, formData, segmentFormData);
      }
      const after = database.prepare('SELECT COUNT(*) AS c FROM project_search_index').get();
      console.log(`[数据库] 查询辅助表已回填 ${after?.c || 0} 个项目`);
    }
  } catch (error) {
    console.warn('[数据库] 查询辅助表迁移失败:', error.message);
  }
}

/**
 * 获取数据库实例
 * @returns {import('better-sqlite3').Database} 数据库实例
 */
function getDatabase() {
  if (!db) {
    return initDatabase();
  }
  return db;
}

/**
 * 检查数据库是否可用
 * @returns {boolean}
 */
function isAvailable() {
  return db !== null;
}

module.exports = { initDatabase, getDatabase, isAvailable };
