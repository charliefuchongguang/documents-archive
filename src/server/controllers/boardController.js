/**
 * 项目看板控制器
 * - 总览/详情只读；项目主数据允许部门负责人（dept_manager）或管理员修改
 */
const dao = require('../database/dao');
const userMgmtDao = require('../database/userMgmtDao');
const boardService = require('../services/boardService');
const projectMasterService = require('../services/projectMasterService');

function resolveScope(req) {
  const userId = req.user?.userid || '';
  const user = userId ? userMgmtDao.getUserWithRelations(userId) : null;
  const roleCode = user ? (user.roleCode || user.role || '') : '';
  const isPrivileged = userId ? userMgmtDao.isPrivilegedUser(userId) : false;
  let departmentId = '';
  if (userId && !isPrivileged) {
    departmentId = user?.departmentId || '';
  }
  return {
    userId,
    isPrivileged,
    departmentId,
    roleCode,
    canEditMaster: projectMasterService.canEditMasterByRole(roleCode)
  };
}

function overview(req, res) {
  try {
    const scope = resolveScope(req);
    const filters = {
      category: String(req.query.category || '').trim(),
      departmentId: String(req.query.departmentId || '').trim(),
      company: String(req.query.company || '').trim(),
      region: String(req.query.region || '').trim(),
      search: String(req.query.search || '').trim()
    };
    const result = boardService.listBoard(scope, filters);
    res.json({ ...result, scope: { isPrivileged: scope.isPrivileged } });
  } catch (error) {
    console.error('[项目看板] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

function detail(req, res) {
  try {
    const scope = resolveScope(req);
    const result = boardService.getBoardDetail(req.params.id, scope);
    if (result.notFound) return res.status(404).json({ error: '项目不存在' });
    if (result.forbidden) return res.status(403).json({ error: '无权访问此项目' });
    res.json(result);
  } catch (error) {
    console.error('[项目看板] 详情失败:', error.message);
    res.status(500).json({ error: error.message });
  }
}

/**
 * 修改项目主数据（仅部门负责人 / 管理员；部门负责人仅限本人部门项目）
 * PUT /api/board/project/:id/master
 */
function updateMaster(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!userId) return res.status(401).json({ error: '未登录' });
    const user = userMgmtDao.getUserWithRelations(userId);
    if (!user) return res.status(403).json({ error: '账号不存在或已禁用' });
    const roleCode = user.roleCode || user.role || '';
    if (!projectMasterService.canEditMasterByRole(roleCode)) {
      return res.status(403).json({ error: '仅部门负责人或管理员可修改项目主数据' });
    }
    const project = dao.getProjectWithDepartment(req.params.id);
    if (!project) return res.status(404).json({ error: '项目不存在' });
    if (!dao.canAccessProject(project, userId)) {
      return res.status(403).json({ error: '无权修改此项目主数据（仅可修改本部门项目）' });
    }
    const result = projectMasterService.updateMaster(req.params.id, req.body || {}, {
      id: userId,
      name: req.user?.name || user.name || ''
    });
    res.json({ success: true, ...result });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('[项目主数据] 修改失败:', error);
    res.status(status).json({ error: error.message || '修改项目主数据失败' });
  }
}

function getSettings(req, res) {
  try {
    res.json({ settings: boardService.getBoardSettings() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

function saveSettings(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!userId || !userMgmtDao.isUserAdmin(userId)) {
      return res.status(403).json({ error: '仅管理员可修改看板配置' });
    }
    const settings = boardService.saveBoardSettings(req.body?.settings || req.body || {});
    res.json({ success: true, settings });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

module.exports = { overview, detail, updateMaster, getSettings, saveSettings };
