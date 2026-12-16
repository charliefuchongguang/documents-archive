/**
 * 合同控制器（公司合同存档：管理员 + 业务共同维护）
 * 可见范围沿用项目的部门级规则；无部门归属的历史合同全员可见。
 */
const contractDao = require('../database/contractDao');
const userMgmtDao = require('../database/userMgmtDao');
const linkDao = require('../database/projectContractLinkDao');
const departmentRules = require('../utils/departmentRules');
const { ALLOWED_REGIONS } = require('../utils/provinces');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mineruService = require('../services/mineru');
const contractExtractService = require('../services/contractExtractService');

const CONTRACT_UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'contracts');

/** 将上传提取的合同文件关联到合同记录（若提供了 contractFileId） */
function tryLinkContractFile(contractId, fileId) {
  if (!contractId || !fileId) return;
  try {
    const db = require('../database/init').getDatabase();
    if (!db) return;
    db.prepare('UPDATE contract_files SET contract_id = ? WHERE id = ?').run(contractId, String(fileId));
  } catch (e) { /* 忽略 */ }
}

/**
 * 合同台账：上传合同文档 → MinerU 4.x/3.x 转 Markdown → AI 提取回款条款
 * multipart: file（必填）, contractId（编辑时可选，用于关联留痕）
 */
async function extractClauses(req, res) {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: '请选择要上传的合同文件' });
    }
    const fileName = req.file.originalname || 'contract.pdf';
    const fileId = crypto.randomUUID();
    fs.mkdirSync(CONTRACT_UPLOAD_DIR, { recursive: true });
    const safeName = `${fileId}_${String(fileName).replace(/[\\/:*?"<>|]/g, '_')}`;
    const absPath = path.join(CONTRACT_UPLOAD_DIR, safeName);
    fs.writeFileSync(absPath, req.file.buffer);

    const localPath = `uploads/contracts/${safeName}`;
    const userId = req.user?.userid || '';
    const db = require('../database/init').getDatabase();
    if (db) {
      db.prepare(`
        INSERT INTO contract_files (id, contract_id, file_name, local_path, uploaded_by, uploaded_by_name)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(fileId, req.body?.contractId || null, fileName, localPath, userId, req.user?.name || '');
    }

    let markdown = '';
    try {
      const converted = await mineruService.convertToMarkdown(req.file.buffer, fileName, `contract-${fileId}`);
      markdown = converted.markdown || '';
    } catch (error) {
      error.status = 502;
      error.message = `合同文档解析失败：${error.message}`;
      throw error;
    }

    const extracted = await contractExtractService.extractFromMarkdown(markdown);
    res.json({ success: true, fileId, fileName, localPath, extracted, markdownLength: markdown.length });
  } catch (error) {
    handleDaoError(res, error);
  }
}

/**
 * 校验并归一合同的公司/省份字段
 * @returns {{ ok: boolean, error?: string, company?: string, province?: string }}
 */
function validateCompanyProvince(companyRaw, provinceRaw) {
  const company = String(companyRaw || '').trim();
  const province = String(provinceRaw || '').trim();
  const validCompanies = Object.values(departmentRules.COMPANY_CODES);
  if (!company || !validCompanies.includes(company)) {
    return { ok: false, error: '请选择所属公司（中交建设 / 中交咨询）' };
  }
  if (company === departmentRules.COMPANY_CODES.ZJJS) {
    if (!province) return { ok: false, error: '中交建设合同请选择所属省份' };
    if (!ALLOWED_REGIONS.has(province)) return { ok: false, error: '所属省份无效' };
    return { ok: true, company, province };
  }
  // 中交咨询（造价）不分省份
  return { ok: true, company, province: '' };
}

/**
 * 是否属于历史遗留合同（无公司/省份/部门归属，保持全员可见）
 */
function isLegacyUnassigned(contract) {
  return !contract.company && !contract.province && !contract.departmentId;
}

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
  if (isLegacyUnassigned(contract)) return true;
  const deptId = departmentRules.resolveContractDepartmentId(contract);
  if (!deptId) return false;
  return !!scope.departmentId && deptId === scope.departmentId;
}

/**
 * 是否可修改/删除该合同（同部门成员或特权用户，不再限制创建人）
 */
function canModify(contract, scope) {
  if (!contract) return false;
  if (scope.isPrivileged) return true;
  if (isLegacyUnassigned(contract)) {
    return !!contract.createdBy && contract.createdBy === scope.userId;
  }
  const deptId = departmentRules.resolveContractDepartmentId(contract);
  if (!deptId) return false;
  return !!scope.departmentId && deptId === scope.departmentId;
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
      company: String(req.query.company || '').trim(),
      province: String(req.query.province || '').trim(),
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
    const check = validateCompanyProvince(req.body?.company, req.body?.province);
    if (!check.ok) return res.status(400).json({ error: check.error });
    const derivedDeptId = departmentRules.resolveContractDepartmentId({
      company: check.company,
      province: check.province
    });
    const contract = contractDao.createContract({
      ...req.body,
      company: check.company,
      province: check.province,
      // 部门归属按公司/省份规则推导
      departmentId: derivedDeptId || '',
      createdBy: scope.userId,
      createdByName: req.user?.name || ''
    });
    tryLinkContractFile(contract.id, req.body?.contractFileId);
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
      return res.status(403).json({ error: '仅同部门成员或管理员可修改此合同' });
    }
    const payload = { ...(req.body || {}) };
    const nextCompany = payload.company !== undefined ? payload.company : existing.company;
    const nextProvince = payload.province !== undefined ? payload.province : existing.province;
    const keepLegacy = existing.source === 'legacy' && !String(nextCompany || '').trim() && !String(nextProvince || '').trim();
    if (!keepLegacy) {
      const check = validateCompanyProvince(nextCompany, nextProvince);
      if (!check.ok) return res.status(400).json({ error: check.error });
      payload.company = check.company;
      payload.province = check.province;
      const derived = departmentRules.resolveContractDepartmentId({
        company: check.company,
        province: check.province
      });
      payload.departmentId = derived || '';
    }
    const contract = contractDao.updateContract(req.params.id, payload);
    tryLinkContractFile(req.params.id, req.body?.contractFileId);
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
      return res.status(403).json({ error: '仅同部门成员或管理员可删除此合同' });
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
  listContractProjects,
  extractClauses
};