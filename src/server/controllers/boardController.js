/**
 * 项目看板控制器（全部只读）
 */
const userMgmtDao = require('../database/userMgmtDao');
const boardService = require('../services/boardService');

function resolveScope(req) {
  const userId = req.user?.userid || '';
  const isPrivileged = userId ? userMgmtDao.isPrivilegedUser(userId) : false;
  let departmentId = '';
  if (userId && !isPrivileged) {
    const user = userMgmtDao.getUserWithRelations(userId);
    departmentId = user?.departmentId || '';
  }
  return { userId, isPrivileged, departmentId };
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

module.exports = { overview, detail, getSettings, saveSettings };
