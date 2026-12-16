/**
 * 存量文件路径审计
 * 用途：排查「多条文件记录共用同一 local_path」的历史数据
 *      （长文件名被截断后撞名，暂存时互相覆盖，归档搬迁后其余记录丢失）
 *
 * 用法：
 *   node scripts/audit-file-paths.js
 *   node scripts/audit-file-paths.js --db path/to/archive.db
 *   node scripts/audit-file-paths.js --json          # 输出 JSON，便于程序处理
 *
 * 只读脚本，不修改数据库与磁盘文件。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SERVER_ROOT = path.join(ROOT, 'src', 'server');
const DEFAULT_DB = path.join(SERVER_ROOT, 'database', 'archive.db');
const DEFAULT_TEMP = path.join(SERVER_ROOT, 'uploads', 'temp');
const DEFAULT_ARCHIVE = path.join(SERVER_ROOT, 'uploads', 'archives');

function loadDatabase() {
  const candidates = [
    path.join(SERVER_ROOT, 'node_modules', 'better-sqlite3'),
    'better-sqlite3'
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (e) { /* 继续尝试 */ }
  }
  throw new Error('无法加载 better-sqlite3，请先在 src/server 下执行 npm install');
}

function parseArgs(argv) {
  const args = {
    dbPath: DEFAULT_DB,
    tempPath: DEFAULT_TEMP,
    archivePath: DEFAULT_ARCHIVE,
    json: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--db') args.dbPath = path.resolve(argv[++i]);
    else if (arg === '--temp') args.tempPath = path.resolve(argv[++i]);
    else if (arg === '--archive') args.archivePath = path.resolve(argv[++i]);
    else if (arg === '--json') args.json = true;
  }
  return args;
}

function toAbs(root, relPath) {
  const parts = String(relPath || '').split('/').filter(Boolean);
  return path.join(root, ...parts);
}

function existsFile(absPath) {
  try {
    return fs.existsSync(absPath) && fs.statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.dbPath)) {
    console.error(`[审计] 数据库不存在: ${args.dbPath}`);
    process.exit(1);
  }

  const Database = loadDatabase();
  const db = new Database(args.dbPath, { readonly: true });
  const files = db
    .prepare(`
      SELECT id, project_id, file_name, doc_type, segment_no, status, local_path
      FROM files
      ORDER BY project_id, created_at
    `)
    .all();
  db.close();

  const byPath = new Map();
  const missing = [];

  for (const file of files) {
    if (!file.local_path) {
      missing.push({ ...file, reason: '无本地路径' });
      continue;
    }
    const key = String(file.local_path).replace(/\\/g, '/').toLowerCase();
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key).push(file);

    const abs = existsFile(toAbs(args.archivePath, file.local_path))
      ? toAbs(args.archivePath, file.local_path)
      : toAbs(args.tempPath, file.local_path);
    if (!existsFile(abs)) {
      missing.push({ ...file, reason: '磁盘文件不存在', checked: abs });
    }
  }

  const duplicates = [...byPath.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([key, group]) => ({ localPath: key, files: group }));

  if (args.json) {
    console.log(JSON.stringify({ total: files.length, duplicates, missing }, null, 2));
    return;
  }

  console.log(`[审计] 数据库: ${args.dbPath}`);
  console.log(`[审计] 文件记录: ${files.length} 条，磁盘缺失: ${missing.length} 条，路径冲突: ${duplicates.length} 组`);

  if (duplicates.length > 0) {
    console.log('\n== 路径冲突（多条记录共用同一物理文件）==');
    for (const group of duplicates) {
      console.log(`\n${group.localPath}`);
      for (const file of group.files) {
        console.log(`  - ${file.file_name}  [${file.status}]  project=${file.project_id}`);
      }
    }
    console.log('\n处理建议：逐一重新上传这些文件（上传会自动分配唯一暂存路径），确认后可继续审核。');
  }

  if (missing.length > 0) {
    console.log('\n== 磁盘缺失（电子档审核会报「尚未存入本地」）==');
    const byProject = new Map();
    for (const file of missing) {
      if (!byProject.has(file.project_id)) byProject.set(file.project_id, []);
      byProject.get(file.project_id).push(file);
    }
    for (const [projectId, group] of byProject) {
      console.log(`\nproject=${projectId}（${group.length} 条）`);
      for (const file of group) {
        console.log(`  - ${file.file_name}  [${file.status}]  ${file.reason}`);
      }
    }
  }

  if (duplicates.length === 0 && missing.length === 0) {
    console.log('\n[审计] 未发现路径冲突或缺失。');
  }
}

main();