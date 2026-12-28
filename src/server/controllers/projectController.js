/**
 * 项目控制器 - 处理项目 CRUD 及关联数据查询
 */
const crypto = require('crypto');
const dao = require('../database/dao');
const projectMasterDao = require('../database/projectMasterDao');
const userMgmtDao = require('../database/userMgmtDao');
const { ALLOWED_REGIONS } = require('../utils/provinces');
const {
  ALLOWED_TENDER_TYPES,
  ALLOWED_PROJECT_TYPES,
  ALLOWED_ROAD_LEVELS,
  ALLOWED_INDUSTRIES
} = require('../utils/projectEnums');
const {
  checkProjectAccess,
  respondProjectAccessCheck,
  touchUpdaterFromReq
} = require('../utils/projectAuth');
const { respondIfProjectLocked, STATUS } = require('../utils/projectStatus');
const archiveStorage = require('../services/archiveStorage');
const archiveTemplates = require('../config/archiveTemplates');
const archiveDao = require('../database/archiveDao');
const projectShortName = require('../services/projectShortName');

/**
 * 解析创建项目时的简称：全称 <=22 字时与全称共用；>22 字时使用传入简称，未传则规则兜底
 * @param {string} name
 * @param {*} rawShortName
 * @returns {{ ok: boolean, shortName?: string, error?: string }}
 */
function resolveCreateShortName(name, rawShortName) {
  const full = projectShortName.normalizeProjectName(name);
  if (projectShortName.charLen(full) <= projectShortName.MAX_SHORT_NAME_LEN) {
    return { ok: true, shortName: full };
  }
  const provided = projectShortName.normalizeShortName(rawShortName);
  if (provided) {
    if (projectShortName.charLen(provided) > projectShortName.MAX_SHORT_NAME_LEN) {
      return { ok: false, error: `项目简称不能超过 ${projectShortName.MAX_SHORT_NAME_LEN} 个字` };
    }
    return { ok: true, shortName: provided };
  }
  return { ok: true, shortName: projectShortName.generateRuleShortName(full) };
}

function conflictMessage(conflict) {
  const existingName = (conflict.existing && (conflict.existing.name || conflict.existing.short_name)) || '';
  const label = conflict.field === 'name' ? '项目全称' : '项目简称';
  return `${label}已存在（与现有项目「${existingName}」重复）`;
}

/**
 * 加载项目并校验访问权限，失败时已写响应
 * @returns {Object|null}
 */
function requireAccessibleProject(req, res, projectId) {
  const project = dao.getProject(projectId);
  const result = checkProjectAccess(project, req.user?.userid);
  if (!respondProjectAccessCheck(res, result)) return null;
  return project;
}

/**
 * 解析 query 中的 status 参数（支持重复参数或逗号分隔）
 * @param {import('express').Request} req
 * @returns {string[]}
 */
function parseStatusQuery(req) {
  const raw = req.query.status;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const allowed = new Set(['draft', 'pending_review', 'review_rejected', 'pending_paper', 'archived']);
  const expanded = list.flatMap((item) => String(item).split(',').map((s) => s.trim()).filter(Boolean));
  return [...new Set(expanded.filter((s) => allowed.has(s)))];
}

/**
 * 解析 query 中的 categoryCode 参数（支持重复参数或逗号分隔）
 * @param {import('express').Request} req
 * @returns {string[]}
 */
function parseCategoryCodeQuery(req) {
  const raw = req.query.categoryCode;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const allowed = new Set(['tender', 'consult', 'cost']);
  const expanded = list.flatMap((item) => String(item).split(',').map((s) => s.trim()).filter(Boolean));
  return [...new Set(expanded.filter((s) => allowed.has(s)))];
}

/**
 * 解析 query 中的 region 参数（支持重复参数或逗号分隔）
 * @param {import('express').Request} req
 * @returns {string[]}
 */
function parseRegionQuery(req) {
  const raw = req.query.region;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const expanded = list.flatMap((item) => String(item).split(',').map((s) => s.trim()).filter(Boolean));
  return [...new Set(expanded.filter((s) => ALLOWED_REGIONS.has(s)))];
}

/**
 * 解析 query 中的枚举多选参数（支持重复参数或逗号分隔）
 * @param {import('express').Request} req
 * @param {string} paramName
 * @param {Set<string>} allowed
 * @returns {string[]}
 */
function parseEnumQuery(req, paramName, allowed) {
  const raw = req.query[paramName];
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const expanded = list.flatMap((item) => String(item).split(',').map((s) => s.trim()).filter(Boolean));
  return [...new Set(expanded.filter((s) => allowed.has(s)))];
}

/**
 * 解析 query 中的普通多值参数（支持重复参数或逗号分隔）
 * @param {import('express').Request} req
 * @param {string} paramName
 * @returns {string[]}
 */
function parseListQuery(req, paramName) {
  const raw = req.query[paramName];
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return [...new Set(
    list.flatMap((item) => String(item).split(',').map((s) => s.trim()).filter(Boolean))
  )];
}

/**
 * 获取项目列表
 * GET /api/projects
 * 非 user 角色：全部；普通用户：本部门（无部门则仅归属人项目）
 * 同时返回可见部门骨架（含无项目的部门），供前端分组展示
 */
function listProjects(req, res) {
  try {
    const { page = 1, pageSize = 20, search = '', categoryId = '' } = req.query;
    const statuses = parseStatusQuery(req);
    const categoryCodes = parseCategoryCodeQuery(req);
    const regions = parseRegionQuery(req);
    const tenderTypes = parseEnumQuery(req, 'tenderType', ALLOWED_TENDER_TYPES);
    const projectTypes = parseEnumQuery(req, 'projectType', ALLOWED_PROJECT_TYPES);
    const roadLevels = parseEnumQuery(req, 'roadLevel', ALLOWED_ROAD_LEVELS);
    const industries = parseEnumQuery(req, 'industry', ALLOWED_INDUSTRIES);
    const userId = req.user?.userid;
    const isPrivileged = userId ? userMgmtDao.isPrivilegedUser(userId) : false;
    let departmentId = '';
    let user = null;
    if (userId) {
      user = userMgmtDao.getUserWithRelations(userId);
      if (!isPrivileged) {
        departmentId = user?.departmentId || '';
      }
    }

    const listOptions = {
      page: Number(page),
      pageSize: Number(pageSize),
      search,
      searchField: String(req.query.searchField || 'name_overview'),
      isPrivileged,
      userId,
      departmentId,
      categoryId,
      categoryCodes,
      statuses,
      regions,
      tenderTypes,
      projectTypes,
      roadLevels,
      industries,
      dateField: String(req.query.dateField || ''),
      dateFrom: String(req.query.dateFrom || ''),
      dateTo: String(req.query.dateTo || ''),
      amountField: String(req.query.amountField || 'totalInvestment'),
      amountMin: req.query.amountMin,
      amountMax: req.query.amountMax,
      mileageMin: req.query.mileageMin,
      mileageMax: req.query.mileageMax,
      years: parseListQuery(req, 'year'),
      ownerNames: parseListQuery(req, 'owner')
    };

    const result = dao.getProjects(listOptions);
    const stats = dao.getProjectStats({
      isPrivileged,
      userId,
      departmentId
    });
    const categoryCounts = dao.getProjectCategoryCounts({ isPrivileged, userId, departmentId });

    // 部门骨架：privileged 全部部门；普通用户仅本部门
    let departments = [];
    if (isPrivileged) {
      departments = userMgmtDao.getDepartments().map((d) => ({
        id: d.id,
        name: d.name,
        sortOrder: d.sortOrder
      }));
    } else if (user?.departmentId) {
      departments = [{
        id: user.departmentId,
        name: user.departmentName || '未命名部门',
        sortOrder: 0
      }];
      // 尽量用部门表中的真实 sort_order
      const dept = userMgmtDao.getDepartmentById(user.departmentId);
      if (dept) {
        departments[0].name = dept.name;
        departments[0].sortOrder = dept.sortOrder;
      }
    }

    res.json({ ...result, departments, stats, categoryCounts });
  } catch (error) {
    console.error('[项目列表] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 列出归档模板及目录项
 * GET /api/archive-templates
 */
function listArchiveTemplates(req, res) {
  try {
    const list = Object.values(archiveTemplates.TEMPLATES).map((t) => ({
      code: t.code,
      label: t.label,
      version: t.version,
      items: t.items.map((it) => ({
        key: it.key,
        name: it.name,
        number: it.number,
        folderName: it.folderName,
        keywords: it.keywords,
        docTypes: it.docTypes
      }))
    }));
    res.json({ version: archiveTemplates.TEMPLATE_VERSION, templates: list });
  } catch (error) {
    console.error('[归档模板列表] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 更新项目归档模板（空值表示自动）
 * PUT /api/projects/:id/archive-template
 * Body: { archiveTemplate: '' | 'tender_agency' | 'gov_procurement' | 'ppp_consult' | 'cost_consult' }
 */
function updateArchiveTemplate(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;
    if (respondIfProjectLocked(res, project)) return;

    const raw = req.body.archiveTemplate !== undefined ? req.body.archiveTemplate : req.body.archive_template;
    const code = String(raw || '').trim();
    if (code && !archiveTemplates.isValidTemplateCode(code)) {
      return res.status(400).json({ error: '归档模板无效' });
    }
    const updated = dao.updateProject(project.id, { archive_template: code });
    touchUpdaterFromReq(project.id, req.user);
    res.json(updated);
  } catch (error) {
    console.error('[更新归档模板] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 列出项目业务分类（招标/咨询/造价）
 * GET /api/project-categories
 */
function listProjectCategories(req, res) {
  try {
    const items = dao.listProjectCategories();
    res.json({ items });
  } catch (error) {
    console.error('[项目分类列表] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 创建新项目
 * POST /api/projects
 * Body: { name, categoryId?, categoryCode?, region, procurementType, projectNo? }
 * 招标项目创建时自动生成编号；造价项目按试运行要求手填，留空则待补。
 */
function createProject(req, res) {
  try {
    const name = projectShortName.normalizeProjectName(req.body.name);
    const region = String(req.body.region || '').trim();
    const procurementType = String(req.body.procurementType || req.body.procurement_type || 'G').trim().toUpperCase();
    const requestedProjectNo = String(
      req.body.projectNo !== undefined ? req.body.projectNo : (req.body.project_no || '')
    ).trim();
    const isLegacy = req.body.isLegacy === true || req.body.isLegacy === 1 ||
      req.body.isLegacy === '1' || req.body.isLegacy === 'true' ||
      req.body.is_legacy === 1 || req.body.is_legacy === '1';
    const { categoryId, categoryCode } = req.body;

    if (!name) return res.status(400).json({ error: '项目名称不能为空' });
    const rawShortName = req.body.shortName !== undefined ? req.body.shortName : req.body.short_name;
    const shortResolved = resolveCreateShortName(name, rawShortName);
    if (!shortResolved.ok) {
      return res.status(400).json({ error: shortResolved.error, field: 'shortName' });
    }
    const shortName = shortResolved.shortName;

    // 全局名称防重：全称/简称与任何现存项目的全称或非空简称交叉互查
    const createConflict = dao.findProjectNameConflict({ name, shortName });
    if (createConflict) {
      return res.status(409).json({ error: conflictMessage(createConflict), field: createConflict.field });
    }

    if (region && !ALLOWED_REGIONS.has(region)) {
      return res.status(400).json({ error: '所属地域无效' });
    }
    if (!['F', 'G', 'H'].includes(procurementType)) {
      return res.status(400).json({ error: '采购类型无效，须为 F / G / H' });
    }

    const userId = req.user?.userid;
    if (!userId) return res.status(401).json({ error: '未登录' });

    const resolved = dao.resolveProjectCategory(categoryId, categoryCode);
    if (!resolved.ok) {
      return res.status(400).json({ error: resolved.error });
    }

    let projectNo = '';
    if (resolved.category.code === 'cost') {
      // 造价项目暂不自动生成 ZCC 编号，试运行期手填/后续补填
      projectNo = requestedProjectNo;
      if (projectNo) {
        const dup = dao.findProjectByProjectNo(projectNo);
        if (dup) {
          return res.status(409).json({ error: `项目编号已存在：${dup.name || projectNo}` });
        }
        const archiveDup = archiveDao.findProjectNoConflict(projectNo);
        if (archiveDup) {
          return res.status(409).json({ error: `项目编号已存在：${archiveDup.project_name || projectNo}` });
        }
        if (projectNo.length > 60) {
          return res.status(400).json({ error: '项目编号不能超过 60 个字符' });
        }
      }
    } else if (isLegacy) {
      // 历史项目：不发号，编号从文档摘录后在复核页手填/修改
      projectNo = requestedProjectNo;
      if (projectNo) {
        const dup = dao.findProjectByProjectNo(projectNo);
        if (dup) {
          return res.status(409).json({ error: `项目编号已存在：${dup.name || projectNo}` });
        }
        const archiveDup = archiveDao.findProjectNoConflict(projectNo);
        if (archiveDup) {
          return res.status(409).json({ error: `项目编号已存在：${archiveDup.project_name || projectNo}` });
        }
        if (projectNo.length > 60) {
          return res.status(400).json({ error: '项目编号不能超过 60 个字符' });
        }
      }
    } else {
      const projectNoYear = new Date().getFullYear().toString().slice(-2);
      projectNo = archiveDao.generateProjectNo(projectNoYear, procurementType);
    }

    const user = userMgmtDao.getUserWithRelations(userId);
    const id = crypto.randomUUID();
    // 归属部门按「分类/省份 → 部门」规则推导（不再取创建人部门快照）
    let derivedDepartmentId = null;
    try {
      derivedDepartmentId = require('../utils/departmentRules').resolveDepartmentId({
        categoryCode: resolved.category.code,
        region
      });
    } catch (e) { derivedDepartmentId = null; }
    let project;
    try {
      project = dao.getDb().transaction(() => {
        const conflict = dao.findProjectNameConflict({ name, shortName });
        if (conflict) {
          const err = new Error(conflictMessage(conflict));
          err.httpStatus = 409;
          err.field = conflict.field;
          throw err;
        }
        return dao.createProject({
          id,
          name,
          shortName,
          createdBy: userId,
          createdByName: req.user?.name || user?.name || '未知用户',
          departmentId: derivedDepartmentId || user?.departmentId || null,
          categoryId: resolved.category.id,
          procurementType,
          region,
          projectNo,
          isLegacy
        });
      })();
    } catch (innerError) {
      if (innerError.httpStatus === 409) {
        return res.status(409).json({ error: innerError.message, field: innerError.field });
      }
      if (/UNIQUE|unique/i.test(String(innerError.message))) {
        const field = /short_name/i.test(String(innerError.message)) ? 'shortName' : 'name';
        return res.status(409).json({
          error: field === 'name' ? '项目全称已存在' : '项目简称已存在',
          field
        });
      }
      throw innerError;
    }
    res.status(201).json(project);
  } catch (error) {
    console.error('[创建项目] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 推荐项目简称（不写库；AI 优先，规则兜底）
 * POST /api/projects/suggest-short-name
 * Body: { name }
 */
async function suggestShortName(req, res) {
  try {
    const name = projectShortName.normalizeProjectName(req.body?.name);
    if (!name) return res.status(400).json({ error: '请输入项目名称' });
    const result = await projectShortName.suggestShortName(name, {
      isTaken: (candidate) => !!dao.findProjectNameConflict({ name: candidate, shortName: candidate })
    });
    res.json(result);
  } catch (error) {
    console.error('[推荐项目简称] 失败:', error.message);
    res.status(500).json({ error: error.message || '生成项目简称失败' });
  }
}

/**
 * 获取项目详情
 * GET /api/projects/:id
 */
function getProject(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;
    const enriched = dao.getProjectWithDepartment(req.params.id) || project;
    // 造价统计表 A 列：已归档项目返回归档序号
    try {
      const archive = archiveDao.getArchive(req.params.id);
      if (archive) enriched.archive_seq_no = archive.seq_no;
    } catch {
      /* 归档表尚未创建时忽略 */
    }
    res.json(enriched);
  } catch (error) {
    console.error('[项目详情] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 更新项目信息
 * PUT /api/projects/:id
 */
function updateProject(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;
    if (respondIfProjectLocked(res, project)) return;

    const payload = { ...req.body };
    // 禁止客户端伪造更新者；由服务端注入
    delete payload.updated_by;
    delete payload.updatedBy;
    delete payload.updated_by_name;
    delete payload.updatedByName;
    delete payload.created_by;
    delete payload.createdBy;
    delete payload.created_by_name;
    delete payload.createdByName;
    // 业务分类 / 项目编号创建后不可改
    delete payload.category_id;
    delete payload.categoryId;
    delete payload.category_code;
    delete payload.categoryCode;
    delete payload.project_no;
    delete payload.projectNo;
    // 地域/采购类型走专用接口（普通用户不可改，管理员可）
    delete payload.region;
    delete payload.procurement_type;
    delete payload.procurementType;

    const rawShort = payload.short_name !== undefined ? payload.short_name : payload.shortName;
    const hasShortInput = rawShort !== undefined;
    delete payload.shortName;

    const oldName = projectShortName.normalizeProjectName(project.name);
    const oldShort = projectShortName.normalizeShortName(project.short_name);
    let newName = oldName;
    let nameProvided = false;
    if (payload.name !== undefined) {
      newName = projectShortName.normalizeProjectName(payload.name);
      if (!newName) return res.status(400).json({ error: '项目名称不能为空' });
      payload.name = newName;
      nameProvided = true;
    }
    const nameChanged = nameProvided && newName !== oldName;

    let finalShort;
    if (nameProvided || hasShortInput) {
      const nameLen = projectShortName.charLen(newName);
      if (hasShortInput) {
        const providedShort = projectShortName.normalizeShortName(rawShort);
        if (nameLen <= projectShortName.MAX_SHORT_NAME_LEN) {
          // 全称不超过 22 字：全称与简称共用
          finalShort = newName;
        } else if (providedShort) {
          if (projectShortName.charLen(providedShort) > projectShortName.MAX_SHORT_NAME_LEN) {
            return res.status(400).json({
              error: `项目简称不能超过 ${projectShortName.MAX_SHORT_NAME_LEN} 个字`,
              field: 'shortName'
            });
          }
          finalShort = providedShort;
        } else if (nameChanged) {
          // 显式传空简称但全称已变更：与未传一致，自定义旧简称保留，否则规则兜底
          const customOldShort = !!oldShort && oldShort !== oldName;
          finalShort = customOldShort ? oldShort : projectShortName.generateRuleShortName(newName);
        } else {
          return res.status(400).json({ error: '请输入项目简称', field: 'shortName' });
        }
      } else if (nameProvided) {
        if (nameLen <= projectShortName.MAX_SHORT_NAME_LEN) {
          finalShort = newName;
        } else if (nameChanged) {
          const customOldShort = !!oldShort && oldShort !== oldName;
          finalShort = customOldShort ? oldShort : projectShortName.generateRuleShortName(newName);
        }
      }
    }

    if (finalShort !== undefined) {
      payload.short_name = finalShort;
    }
    const shortChanged = finalShort !== undefined && finalShort !== oldShort;
    if (nameChanged || shortChanged) {
      const checkShort = finalShort !== undefined ? finalShort : oldShort;
      const conflict = dao.findProjectNameConflict({
        name: newName,
        shortName: checkShort,
        excludeId: project.id,
        checkName: nameChanged,
        checkShortName: shortChanged
      });
      if (conflict) {
        return res.status(409).json({
          error: conflictMessage(conflict),
          field: conflict.field
        });
      }
    }

    if (req.user?.userid) {
      payload.updated_by = req.user.userid;
      payload.updated_by_name = req.user.name || '';
    }

    const updated = dao.updateProject(req.params.id, payload);
    res.json(updated);
  } catch (error) {
    console.error('[更新项目] 失败:', error.message);
    if (error && /UNIQUE|unique/i.test(String(error.message))) {
      const field = /short_name/i.test(String(error.message)) ? 'shortName' : 'name';
      return res.status(409).json({
        error: field === 'name' ? '项目全称已存在' : '项目简称已存在',
        field
      });
    }
    res.status(500).json({ error: error.message });
  }
}

/**
 * 同步 merged_data 中的项目编号（含标段表单）
 * @param {string} projectId
 * @param {string} projectNo
 */
function syncMergedProjectNo(projectId, projectNo) {
  const merged = dao.getMergedData(projectId);
  if (!merged) return;

  let baseFormData = {};
  if (merged.form_data && typeof merged.form_data === 'object') {
    baseFormData = { ...merged.form_data };
  } else if (typeof merged.form_data === 'string') {
    try {
      const parsed = JSON.parse(merged.form_data);
      if (parsed && typeof parsed === 'object') baseFormData = parsed;
    } catch {
      baseFormData = {};
    }
  }
  const formData = { ...baseFormData, projectNo };

  let segmentFormData = merged.segment_form_data;
  if (Array.isArray(segmentFormData)) {
    segmentFormData = segmentFormData.map((item) => {
      if (!item || typeof item !== 'object') return item;
      if (item.formData && typeof item.formData === 'object') {
        return { ...item, formData: { ...item.formData, projectNo } };
      }
      return { ...item, projectNo };
    });
  }

  dao.saveMergedData({
    projectId,
    formData,
    conflicts: merged.conflicts || {},
    segmentFormData
  });
}

/**
 * 试运行期人工修改项目编号
 * PUT /api/projects/:id/project-no
 * Body: { projectNo }
 * 允许创建人/管理员在归档前修改；归档后锁定。
 */
function updateProjectNo(req, res) {
  try {
    const userId = req.user?.userid;
    if (!userId) return res.status(401).json({ error: '未登录' });

    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;

    // 同部门成员（可访问者）均可修改，不再限制创建人
    if (project.status === STATUS.ARCHIVED) {
      return res.status(409).json({ error: '已归档项目编号不可修改' });
    }

    const raw = req.body?.projectNo !== undefined ? req.body.projectNo : req.body?.project_no;
    const projectNo = String(raw == null ? '' : raw).trim();
    if (!projectNo) return res.status(400).json({ error: '项目编号不能为空' });
    if (projectNo.length > 60) return res.status(400).json({ error: '项目编号不能超过 60 个字符' });

    const dup = dao.findProjectByProjectNo(projectNo, project.id);
    if (dup) {
      return res.status(409).json({ error: `项目编号已存在：${dup.name || projectNo}` });
    }
    const archiveDup = archiveDao.findProjectNoConflict(projectNo, project.id);
    if (archiveDup) {
      return res.status(409).json({ error: `项目编号已存在：${archiveDup.project_name || projectNo}` });
    }

    dao.updateProject(project.id, {
      project_no: projectNo,
      updated_by: userId,
      updated_by_name: req.user?.name || ''
    });

    syncMergedProjectNo(project.id, projectNo);
    archiveDao.updateProjectNumber(project.id, projectNo);

    // 手工输入招标编号时抬高流水，避免后续自动编号重号
    const matched = projectNo.match(/^ZEC-Z(\d{2})[GHF]-(\d{3})$/i);
    if (matched) {
      archiveDao.ensureProjectNoSeqAtLeast(matched[1], Number(matched[2]));
    }

    const enriched = dao.getProjectWithDepartment(project.id);
    try {
      const archive = archiveDao.getArchive(project.id);
      if (archive) enriched.archive_seq_no = archive.seq_no;
    } catch {
      /* 归档表尚未创建时忽略 */
    }
    res.json(enriched);
  } catch (error) {
    console.error('[修改项目编号] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 获取项目下的文件列表
 * GET /api/projects/:id/files
 */
function listProjectFiles(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;

    const files = dao.getFilesByProject(req.params.id);
    files.forEach(f => {
      try { f.extracted_data = JSON.parse(f.extracted_data); } catch {}
    });
    res.json(files);
  } catch (error) {
    console.error('[项目文件列表] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 获取项目合并后的表单数据
 * GET /api/projects/:id/merged-data
 */
function getMergedData(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;

    const data = dao.getMergedData(req.params.id);
    // 部门负责人修改过的主数据字段覆盖归档提取值（回显与后续保存以覆盖值为准）
    const overrides = projectMasterDao.getOverrides(req.params.id);
    if (!data) {
      res.json({ form_data: overrides, conflicts: {} });
      return;
    }
    if (Object.keys(overrides).length) {
      const base = data.form_data && typeof data.form_data === 'object' ? data.form_data : {};
      data.form_data = { ...base, ...overrides };
    }
    res.json(data);
  } catch (error) {
    console.error('[合并数据] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 保存项目合并后的表单数据
 * POST /api/projects/:id/merged-data
 * Body: { formData: object, conflicts?: object }
 */
function saveMergedData(req, res) {
  try {
    const existing = requireAccessibleProject(req, res, req.params.id);
    if (!existing) return;

    if (respondIfProjectLocked(res, existing)) return;

    const { formData, conflicts, segmentFormData } = req.body;
    if (!formData) return res.status(400).json({ error: '缺少 formData 参数' });

    const result = dao.saveMergedData({
      projectId: req.params.id,
      formData,
      conflicts: conflicts || {},
      segmentFormData: segmentFormData || null
    });
    touchUpdaterFromReq(req.params.id, req.user);
    res.json(result);
  } catch (error) {
    console.error('[保存合并数据] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 推断被删除的标段索引（前端未传 removedIndex 时兜底）
 * @param {Array} oldSegments
 * @param {Array} newSegments
 * @returns {number}
 */
function inferRemovedSegmentIndex(oldSegments, newSegments) {
  const len = Math.min(oldSegments.length, newSegments.length);
  for (let i = 0; i < len; i++) {
    if (String(oldSegments[i]?.name || '') !== String(newSegments[i]?.name || '')) {
      return i;
    }
  }
  return newSegments.length;
}

/**
 * 更新标段配置
 * PUT /api/projects/:id/segments
 * Body: { segments: [{name: "第一标段"}, {name: "第二标段"}], removedIndex? }
 */
function updateSegments(req, res) {
  try {
    const { id } = req.params;
    const existing = requireAccessibleProject(req, res, id);
    if (!existing) return;
    if (respondIfProjectLocked(res, existing)) return;

    const { segments } = req.body;
    if (!Array.isArray(segments)) {
      return res.status(400).json({ error: 'segments 必须为数组' });
    }

    const oldSegments = dao.getProjectSegments(id);
    let removal = null;
    if (segments.length < oldSegments.length) {
      const provided = Number(req.body.removedIndex);
      const removedIndex = Number.isInteger(provided) && provided >= 0
        ? provided
        : inferRemovedSegmentIndex(oldSegments, segments);
      // 删除标段：级联重编号（文件段号前移、复核表单按下标裁剪），不再拦截
      removal = dao.applySegmentRemoval(id, removedIndex);
    }

    dao.updateProjectSegments(id, segments);
    touchUpdaterFromReq(id, req.user);
    res.json({ success: true, removal });
  } catch (error) {
    console.error('[更新标段] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 获取项目标段配置
 * GET /api/projects/:id/segments
 */
function getSegments(req, res) {
  try {
    const { id } = req.params;
    const project = requireAccessibleProject(req, res, id);
    if (!project) return;

    const segments = dao.getProjectSegments(id);
    res.json({ success: true, segments });
  } catch (error) {
    console.error('[获取标段] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 更新采购内容类型
 * PUT /api/projects/:id/procurement-type
 * Body: { procurementType: 'F' | 'G' | 'H' }
 */
function updateProcurementType(req, res) {
  try {
    const { id } = req.params;
    const existing = requireAccessibleProject(req, res, id);
    if (!existing) return;
    if (respondIfProjectLocked(res, existing)) return;

    // 创建后仅管理员可改采购类型（普通用户在详情页锁定）
    if (!userMgmtDao.isUserAdmin(req.user?.userid)) {
      return res.status(403).json({ error: '创建后仅管理员可修改采购类型' });
    }

    const { procurementType } = req.body;
    if (!procurementType) {
      return res.status(400).json({ error: '缺少 procurementType 参数' });
    }
    const type = String(procurementType).trim().toUpperCase();
    if (!['F', 'G', 'H'].includes(type)) {
      return res.status(400).json({ error: '采购类型无效，须为 F / G / H' });
    }
    dao.updateProjectProcurementType(id, type);
    touchUpdaterFromReq(id, req.user);
    res.json({ success: true });
  } catch (error) {
    console.error('[更新采购类型] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 更新所属地域（省份）
 * PUT /api/projects/:id/region
 * Body: { region: string } — 中国省份名称，可为空
 */
function updateRegion(req, res) {
  try {
    const { id } = req.params;
    const existing = requireAccessibleProject(req, res, id);
    if (!existing) return;
    if (respondIfProjectLocked(res, existing)) return;

    // 可访问者（同部门成员）在归档前均可修改所属地域，不再限管理员
    const { region } = req.body;
    if (region === undefined || region === null) {
      return res.status(400).json({ error: '缺少 region 参数' });
    }
    const regionStr = String(region).trim();
    if (regionStr && !ALLOWED_REGIONS.has(regionStr)) {
      return res.status(400).json({ error: '所属地域无效' });
    }
    dao.updateProjectRegion(id, regionStr);
    touchUpdaterFromReq(id, req.user);
    res.json({ success: true });
  } catch (error) {
    console.error('[更新所属地域] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 管理员调整项目所属部门与临时归属人（归档前提交）
 * PUT /api/projects/:id/ownership
 * Body: { departmentId: string, ownerUserId: string }
 */
function reassignOwnership(req, res) {
  try {
    const userId = req.user?.userid;
    if (!userId || !userMgmtDao.isUserAdmin(userId)) {
      return res.status(403).json({ error: '仅管理员可调整项目归属' });
    }

    const project = dao.getProject(req.params.id);
    if (!project) {
      return res.status(404).json({ error: '项目不存在' });
    }
    if (project.status === 'archived' || project.status === 'pending_review') {
      return res.status(409).json({ error: '当前项目状态不可调整归属' });
    }

    const { ownerUserId } = req.body || {};
    if (!ownerUserId) {
      return res.status(400).json({ error: '请选择归属人' });
    }

    const owner = userMgmtDao.getUserWithRelations(ownerUserId);
    if (!owner || owner.status !== 'active') {
      return res.status(400).json({ error: '所选归属人无效或已停用' });
    }

    // 部门归属由规则表实时推导，不再手工调整
    const updated = dao.reassignProjectOwnership(project.id, {
      ownerUserId: owner.id,
      ownerUserName: owner.name || '',
      updatedBy: userId,
      updatedByName: req.user?.name || ''
    });

    res.json(updated);
  } catch (error) {
    console.error('[调整项目归属] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 删除项目（未归档项目；清理本地暂存与归档文件）
 * DELETE /api/projects/:id
 */
async function deleteProject(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;

    if (project.status === STATUS.ARCHIVED) {
      return res.status(409).json({ error: '已归档项目请通过撤回归档删除' });
    }
    if (project.status === STATUS.PENDING_PAPER) {
      return res.status(409).json({ error: '待纸质核对项目请先完成纸质核对，或在归档记录中撤回归档' });
    }
    if (project.status === STATUS.PENDING_REVIEW) {
      return res.status(409).json({ error: '待审核项目无法删除，请先驳回审核' });
    }

    await archiveStorage.cleanupProjectStoredFiles(project.id);
    dao.deleteProject(project.id);

    res.json({ success: true, message: '项目已删除' });
  } catch (error) {
    console.error('[删除项目] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 项目关联的合同列表（弱关联，仅溯源参考）
 * GET /api/projects/:id/contracts
 */
function listProjectContracts(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;
    const linkDao = require('../database/projectContractLinkDao');
    res.json({ items: linkDao.listByProject(project.id) });
  } catch (error) {
    console.error('[项目关联合同] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 新增项目↔合同弱关联（可空可多选，不做必填校验）
 * POST /api/projects/:id/contracts  Body: { contractId }
 */
function linkProjectContract(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;
    const contractId = String(req.body?.contractId || req.body?.contract_id || '').trim();
    if (!contractId) return res.status(400).json({ error: '缺少 contractId' });

    const linkDao = require('../database/projectContractLinkDao');
    const result = linkDao.link(project.id, contractId, req.user);
    touchUpdaterFromReq(project.id, req.user);
    res.status(result.created ? 201 : 200).json({
      success: true,
      items: linkDao.listByProject(project.id)
    });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('[关联合同] 失败:', error.message);
    res.status(status).json({ error: error.message });
  }
}

/**
 * 解除项目↔合同弱关联
 * DELETE /api/projects/:id/contracts/:contractId
 */
function unlinkProjectContract(req, res) {
  try {
    const project = requireAccessibleProject(req, res, req.params.id);
    if (!project) return;
    const linkDao = require('../database/projectContractLinkDao');
    linkDao.unlink(project.id, req.params.contractId);
    touchUpdaterFromReq(project.id, req.user);
    res.json({ success: true, items: linkDao.listByProject(project.id) });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('[解除关联合同] 失败:', error.message);
    res.status(status).json({ error: error.message });
  }
}

/**
 * 管理员：清空并全量重建查询辅助表
 * POST /api/projects/search-index/rebuild
 */
function rebuildSearchIndex(req, res) {
  try {
    const psi = require('../database/projectSearchIndex');
    const result = psi.rebuildAllProjectSearchIndexes();
    res.json({
      success: true,
      projectCount: result.projectCount,
      segmentCount: result.segmentCount,
      message: `已重建 ${result.projectCount} 个项目、${result.segmentCount} 条标段索引`
    });
  } catch (error) {
    console.error('[重建查询索引] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

module.exports = {
  listProjects,
  listArchiveTemplates,
  updateArchiveTemplate,
  listProjectCategories,
  createProject,
  suggestShortName,
  getProject,
  updateProject,
  updateProjectNo,
  listProjectFiles,
  getMergedData,
  saveMergedData,
  updateSegments,
  getSegments,
  updateProcurementType,
  updateRegion,
  reassignOwnership,
  listProjectContracts,
  linkProjectContract,
  unlinkProjectContract,
  deleteProject,
  rebuildSearchIndex,
};
