/**
 * 归档存储：本地暂存搬迁到最终归档路径（仅本地磁盘）
 */
const dao = require('../database/dao');
const archiveDao = require('../database/archiveDao');
const localStorage = require('./localStorage');
const storagePaths = require('../utils/storagePaths');
const logger = require('../utils/logger');
const archiveTemplates = require('../config/archiveTemplates');

/**
 * 将项目全部文件从本地暂存移至最终归档路径
 * @param {string} projectId
 * @param {Object} project - projects 表记录
 * @param {string} year - 4 位中标年份
 * @returns {Promise<void>}
 */
async function moveProjectFilesToFinalArchive(projectId, project, year, templateCode) {
  const projectWithDept = dao.getProjectWithDepartment(projectId);
  const categoryName = projectWithDept?.category_name || '招标';
  const files = dao.getFilesByProject(projectId);
  const template = archiveTemplates.getTemplate(templateCode)
    || archiveTemplates.getTemplate(archiveTemplates.resolveTemplateCode(projectWithDept || project, {}));

  if (!template) {
    throw new Error('归档模板不存在');
  }

  const basePathArgs = {
    region: project.region,
    year,
    procurementType: project.procurement_type || 'G',
    categoryName,
    projectName: project.name
  };

  const filePlans = files.map((file) => {
    const segmentNo = file.segment_no || 0;
    const folderItem = archiveTemplates.resolveFolderItem(template, file);
    return { file, segmentNo, folderItem };
  });

  // 先做全量预检并生成搬迁计划：任一文件缺失或路径冲突都在搬迁前报错，
  // 避免「搬到一半中断」留下部分已归档、部分仍指向暂存的半成品状态。
  const localPathOwners = new Map();
  for (const { file } of filePlans) {
    const key = String(file.local_path || '').replace(/\\/g, '/');
    if (!key) continue;
    localPathOwners.set(key, (localPathOwners.get(key) || 0) + 1);
  }
  const duplicated = [...localPathOwners.entries()]
    .filter(([, count]) => count > 1)
    .map(([p]) => p);
  if (duplicated.length > 0) {
    const names = filePlans
      .filter(({ file }) => duplicated.includes(String(file.local_path || '').replace(/\\/g, '/')))
      .map(({ file }) => file.file_name);
    const err = new Error(
      `以下文件本地路径重复（可能互相覆盖），请重新上传后再归档：${names.join('、')}`
    );
    err.statusCode = 400;
    throw err;
  }

  const usedArchivePaths = new Set();
  const plans = [];
  for (const { file, segmentNo, folderItem } of filePlans) {
    const stagingAbs = storagePaths.resolveLocalAbs(file.local_path)
      || (file.local_path ? storagePaths.localStagingAbs(file.local_path) : null);
    if (!stagingAbs || !localStorage.fileExists(stagingAbs)) {
      const err = new Error(`文件「${file.file_name}」尚未存入本地，无法归档`);
      err.statusCode = 400;
      throw err;
    }

    const baseArchiveRel = storagePaths.relativeArchive({
      ...basePathArgs,
      segmentNo,
      folderName: folderItem.folderName,
      fileName: file.file_name
    });
    // 已在目标归档路径（重跑归档）时沿用原路径；否则同批次重名或磁盘已有同名文件时自动加 _2、_3…
    // isTaken 排除「本文件当前所在位置」：重跑归档时它会被搬走，不算占用。
    const alreadyArchivedHere = stagingAbs === storagePaths.localArchiveAbs(baseArchiveRel);
    const archiveRel = alreadyArchivedHere
      ? baseArchiveRel
      : storagePaths.dedupeArchiveRelPath(
        baseArchiveRel,
        usedArchivePaths,
        (rel) => {
          const abs = storagePaths.localArchiveAbs(rel);
          return abs !== stagingAbs && localStorage.fileExists(abs);
        }
      );
    if (alreadyArchivedHere) {
      usedArchivePaths.add(baseArchiveRel.toLowerCase());
    }

    plans.push({
      file,
      folderItem,
      stagingAbs,
      archiveRel,
      archiveAbs: storagePaths.localArchiveAbs(archiveRel)
    });
  }

  // 预检通过后再搬迁并写库
  for (const plan of plans) {
    const { file, folderItem, stagingAbs, archiveRel, archiveAbs } = plan;

    if (stagingAbs !== archiveAbs) {
      localStorage.moveFile(stagingAbs, archiveAbs);
    }

    dao.updateFile(file.id, {
      local_path: archiveRel,
      folder_key: `${template.code}:${folderItem.key}`
    });
    logger.info('归档', `本地已搬迁: ${file.file_name}`, {
      projectId,
      from: stagingAbs,
      to: archiveAbs
    });
  }

  // 再按模板创建全部目录；没有文件的目录追加“（空）”
  const segmentNos = new Set(filePlans.map((p) => p.segmentNo));
  let segmentConfig = [];
  try {
    segmentConfig = JSON.parse(project.segments || '[]');
  } catch {
    segmentConfig = [];
  }
  if (segmentConfig.length > 1) {
    for (let i = 1; i <= segmentConfig.length; i++) segmentNos.add(i);
  } else if (segmentNos.size === 0) {
    segmentNos.add(0);
  }

  for (const segmentNo of segmentNos) {
    const usedKeys = new Set(
      filePlans.filter((p) => p.segmentNo === segmentNo).map((p) => p.folderItem.key)
    );
    const projectDir = storagePaths.relativeProjectDir({ ...basePathArgs, segmentNo });

    for (const folderItem of template.items) {
      const hasFiles = usedKeys.has(folderItem.key);
      if (!hasFiles && folderItem.createIfFiles) continue;
      const folderName = archiveTemplates.getFolderDisplayName(folderItem, hasFiles);
      const relDir = `${projectDir}/${storagePaths.sanitizePathSegment(folderName)}`;
      localStorage.ensureDirectory(storagePaths.localArchiveAbs(relDir));
    }
  }

  const localStagingDir = storagePaths.localStagingAbs(projectId);
  try {
    localStorage.deleteDirectory(localStagingDir);
  } catch (error) {
    logger.warn('归档', `清理本地暂存目录失败（继续）: ${localStagingDir}`, error);
  }
}

/**
 * 删除项目本地暂存目录
 * @param {string} projectId
 * @returns {Promise<void>}
 */
async function cleanupProjectStaging(projectId) {
  const localStagingDir = storagePaths.localStagingAbs(projectId);
  try {
    localStorage.deleteDirectory(localStagingDir);
  } catch (error) {
    logger.warn('本地存储', `删除项目暂存目录失败（继续）: ${localStagingDir}`, error);
  }
}

/**
 * 按库中路径尽力删除本地物理文件（撤回归档）
 * @param {string} projectId
 * @returns {Promise<void>}
 */
async function cleanupProjectStoredFiles(projectId) {
  const files = dao.getFilesByProject(projectId);
  const archiveRefs = new Set();

  for (const file of files) {
    localStorage.tryDeleteByRel(file.local_path);
    // 兜底：从文件相对路径推导项目目录
    if (file.local_path) {
      const parts = String(file.local_path).split('/').filter(Boolean);
      if (parts.length >= 2) archiveRefs.add(`${parts[0]}/${parts[1]}`);
    }
  }

  // 优先使用归档记录中的 archive_ref（包含空目录所在项目目录）
  try {
    for (const row of archiveDao.getArchivesByProject(projectId)) {
      if (row.archive_ref) archiveRefs.add(row.archive_ref);
    }
  } catch (error) {
    logger.warn('归档', `读取归档目录失败（继续）: ${projectId}`, error);
  }

  for (const ref of archiveRefs) {
    try {
      localStorage.deleteDirectory(storagePaths.localArchiveAbs(ref));
    } catch (error) {
      logger.warn('本地存储', `删除项目归档目录失败（继续）: ${ref}`, error);
    }
  }

  await cleanupProjectStaging(projectId);
}

module.exports = {
  moveProjectFilesToFinalArchive,
  cleanupProjectStaging,
  cleanupProjectStoredFiles
};