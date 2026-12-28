/**
 * 项目路由 - /api/projects/*
 */
const express = require('express');
const router = express.Router();
const projectController = require('../controllers/projectController');
const { requireAuth, requireAdmin } = require('../middleware/auth');

// 获取项目列表
router.get('/', projectController.listProjects);

// 创建新项目
router.post('/', projectController.createProject);

// 推荐项目简称（须在 /:id 之前）
router.post('/suggest-short-name', requireAuth, projectController.suggestShortName);

// 管理员：重建查询辅助表（须在 /:id 之前）
router.post('/search-index/rebuild', requireAdmin, projectController.rebuildSearchIndex);

// 归档模板（须在 /:id 通用路由之前）
router.put('/:id/archive-template', requireAuth, projectController.updateArchiveTemplate);

// 项目↔合同弱关联（仅溯源参考，不参与统计；须在 /:id 通用路由之前）
router.get('/:id/contracts', requireAuth, projectController.listProjectContracts);
router.post('/:id/contracts', requireAuth, projectController.linkProjectContract);
router.delete('/:id/contracts/:contractId', requireAuth, projectController.unlinkProjectContract);

// 获取项目详情
router.get('/:id', projectController.getProject);

// 试运行期人工修改项目编号（归档前，创建人/管理员）
router.put('/:id/project-no', requireAuth, projectController.updateProjectNo);

// 更新项目信息
router.put('/:id', projectController.updateProject);

// 删除项目（未归档）
router.delete('/:id', projectController.deleteProject);

// 管理员调整所属部门与临时归属人（须在 /:id 通用路由旁单独注册）
router.put('/:id/ownership', requireAdmin, projectController.reassignOwnership);

// 获取项目下的文件列表
router.get('/:id/files', projectController.listProjectFiles);

// 获取项目合并后的表单数据
router.get('/:id/merged-data', projectController.getMergedData);

// 保存项目合并后的表单数据
router.post('/:id/merged-data', projectController.saveMergedData);

// 保存项目标段配置
router.put('/:id/segments', requireAuth, projectController.updateSegments);

// 获取项目标段配置
router.get('/:id/segments', requireAuth, projectController.getSegments);

// 保存采购内容类型
router.put('/:id/procurement-type', requireAuth, projectController.updateProcurementType);

// 保存所属地域（省份）
router.put('/:id/region', requireAuth, projectController.updateRegion);

module.exports = router;
