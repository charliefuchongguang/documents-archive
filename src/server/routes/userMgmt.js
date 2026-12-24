/**
 * 用户管理路由 - /api/departments, /api/roles, /api/users
 * 修改记录：2026-12-23 用户/角色/部门改由统一系统维护，本系统仅保留只读查询
 */
const express = require('express');
const deptRouter = express.Router();
const roleRouter = express.Router();
const userRouter = express.Router();
const userMgmtController = require('../controllers/userMgmtController');
const { requireAdmin } = require('../middleware/auth');

function gone(req, res) {
  res.status(410).json({ error: '用户、部门、角色请在统一用户系统中维护' });
}

// 部门：地域部门配置仍需读取列表
deptRouter.get('/', requireAdmin, userMgmtController.listDepartments);
deptRouter.post('/', requireAdmin, gone);
deptRouter.put('/:id', requireAdmin, gone);
deptRouter.delete('/:id', requireAdmin, gone);

// 角色
roleRouter.get('/', requireAdmin, userMgmtController.listRoles);
roleRouter.post('/', requireAdmin, gone);
roleRouter.put('/:id', requireAdmin, gone);
roleRouter.delete('/:id', requireAdmin, gone);

// 用户
userRouter.get('/', requireAdmin, userMgmtController.listUsers);
userRouter.get('/:id', requireAdmin, userMgmtController.getUser);
userRouter.post('/', requireAdmin, gone);
userRouter.put('/:id', requireAdmin, gone);
userRouter.delete('/:id', requireAdmin, gone);
userRouter.put('/:id/reset-password', requireAdmin, gone);

module.exports = { deptRouter, roleRouter, userRouter };
