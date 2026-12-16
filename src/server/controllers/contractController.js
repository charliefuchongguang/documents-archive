/**
 * 合同控制器（公司合同存档：管理员 + 业务共同维护）
 * 可见范围沿用项目的部门级规则；无部门归属的历史合同全员可见。
 */
const contractDao = require('../database/contractDao');
const userMgmtDao = require('../database/userMgmtDao');
const linkDao = require('../database/projectContractLinkDao');

function handleDaoError(res, err) {
  const status = err.status || 500;
  if (status >= 500) {
    console.error('[合同]', err);
  }
  res.status(status).json({ error: err.message || '操作失败' });
}

/**
 * 解析当前用户的合同可见范围
 * @param {import('express').Request} req
 * @returns {{ isPrivileged: boolean, departmentId: string, userId: string }}
 */
function resolveScope(req) {
  const userId = req.user?.userid || '';
  const isPrivileged = userId ? userMgmtDao.isPrivilegedUser(userId) : false;
  let departmentId = '';
  if (userId) {
    const user = userMgmtDao.getUserWithRelations(userId);
    departmentId = user?.departmentId || '';
  }
  return { isPrivileged, departmentId, userId };
}

/**
 * 是否可读取该合同
 */
function canRead(contract, scope) {
  if (!contract) return false;
  if (scope.isPrivileged) return true;
  // 历史导入合同无部门归属，全员可见
  if (!contract.departmentId) return true;
  return !!scope.departmentId && contract.departmentId === scope.departmentId;
}

/**
 * 是否可修改/删除该合同（管理员、创建人，或同部门成员）
 */
function canModify(contract, scope) {
  if (!contract) return false;
  if (scope.isPrivileged) return true;
  if (contract.createdBy && contract.createdBy === scope.userId) return true;
  if (!contract.departmentId) return false;
  return !!scope.departmentId && contract.departmentId === scope.departmentId;
}

function listContracts(req, res) {
  try {
    const scope = resolveScope(req);
    const page = parseInt(req.query.page, 10) || 1;
    const pageSize = parseInt(req.query.pageSize, 10) || 50;
    const search = String(req.query.search || '').trim();
    const result = contractDao.listContracts({
      page,
      pageSize,
      search,
      paymentOnly: req.query.paymentOnly,
      childOnly: req.query.childOnly,
      missingCredit: req.query.missingCredit,
      frameworkOnly: req.query.frameworkOnly,
      isPrivileged: scope.isPrivileged,
      departmentId: scope.departmentId
    });
    res.json(result);
  } catch (err) {
    handleDaoError(res, err);
  }
}

function createContract(req, res) {
  try {
    const scope = resolveScope(req);
    const contract = contractDao.createContract({
      ...req.body,
      // 部门归属取创建人所在部门；管理员可显式指定
      departmentId: req.body?.departmentId || scope.departmentId || '',
      createdBy: scope.userId,
      createdByName: req.user?.name || ''
    });
    res.status(201).json(contract);
  } catch (err) {
    handleDaoError(res, err);
  }
}

function getContract(req, res) {
  try {
    const scope = resolveScope(req);
    const detail = contractDao.getContractDetail(req.params.id, scope.userId);
    if (!detail) {
      return res.status(404).json({ error: '合同不存在' });
    }
    if (!canRead(detail, scope)) {
      return res.status(403).json({ error: '无权访问此合同' });
    }
    res.json(detail);
  } catch (err) {
    handleDaoError(res, err);
  }
}

function updateContract(req, res) {
  try {
    const scope = resolveScope(req);
    const existing = contractDao.getContractById(req.params.id);
    if (!existing) return res.status(404).json({ error: '合同不存在' });
    if (!canModify(existing, scope)) {
      return res.status(403).json({ error: '仅创建人、同部门成员或管理员可修改此合同' });
    }
    const contract = contractDao.updateContract(req.params.id, req.body || {});
    res.json(contract);
  } catch (err) {
    handleDaoError(res, err);
  }
}

function deleteContract(req, res) {
  try {
    const scope = resolveScope(req);
    const existing = contractDao.getContractById(req.params.id);
    if (!existing) return res.status(404).json({ error: '合同不存在' });
    if (!canModify(existing, scope)) {
      return res.status(403).json({ error: '仅创建人、同部门成员或管理员可删除此合同' });
    }
    const result = contractDao.deleteContract(req.params.id);
    res.json(result);
  } catch (err) {
    handleDaoError(res, err);
  }
}

function searchContracts(req, res) {
  try {
    const q = String(req.query.q || '').trim();
    const limit = parseInt(req.query.limit, 10) || 20;
    const result = contractDao.searchContracts({
      q,
      limit,
      frameworkOnly: req.query.frameworkOnly
    });
    res.json(result);
  } catch (err) {
    handleDaoError(res, err);
  }
}

/**
 * 某合同被哪些项目引用（仅参考链接，不参与统计）
 */
function listContractProjects(req, res) {
  try {
    const scope = resolveScope(req);
    const existing = contractDao.getContractById(req.params.id);
    if (!existing) return res.status(404).json({ error: '合同不存在' });
    if (!canRead(existing, scope)) {
      return res.status(403).json({ error: '无权访问此合同' });
    }
    res.json({ items: linkDao.listByContract(req.params.id) });
  } catch (err) {
    handleDaoError(res, err);
  }
}

module.exports = {
  listContracts,
  createContract,
  getContract,
  updateContract,
  deleteContract,
  searchContracts,
  listContractProjects
};