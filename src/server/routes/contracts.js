/**
 * 合同路由 - /api/contracts
 * 公司合同存档：管理员 + 业务共同维护，可见范围沿用项目的部门级规则。
 * 与归档项目为「弱关联」（/api/projects/:id/contracts），不参与任何业务统计。
 */
const express = require('express');
const multer = require('multer');
const router = express.Router();
const contractController = require('../controllers/contractController');
const { requireAuth } = require('../middleware/auth');

const uploadContract = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 * 1024 }
});

// 合同搜索（关联选择器 / 父合同选择），全公司可搜只读摘要；须在 /:id 之前
router.get('/search', requireAuth, contractController.searchContracts);

// 上传合同并 AI 提取回款条款（MinerU 解析 → DeepSeek 提取），须在 /:id 之前
router.post('/extract-clauses', requireAuth, uploadContract.single('file'), contractController.extractClauses);

router.get('/', requireAuth, contractController.listContracts);
router.post('/', requireAuth, contractController.createContract);
router.get('/:id', requireAuth, contractController.getContract);
router.put('/:id', requireAuth, contractController.updateContract);
router.delete('/:id', requireAuth, contractController.deleteContract);

// 该合同被哪些项目引用（仅参考链接）
router.get('/:id/projects', requireAuth, contractController.listContractProjects);

module.exports = router;