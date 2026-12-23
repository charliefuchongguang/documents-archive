/**
 * 财务工作台控制器
 * - 读：特权用户（管理员/财务/公司领导）
 * - 写：仅管理员与财务角色（流水只追加 + 冲正）
 */
const userMgmtDao = require('../database/userMgmtDao');
const financeService = require('../services/financeService');

function getUserRoleCode(userId) {
  try {
    const db = require('../database/init').getDatabase();
    if (!db) return '';
    const row = db.prepare(`
      SELECT r.code FROM users u JOIN roles r ON u.role_id = r.id
      WHERE u.id = ? AND u.status = 'active'
    `).get(userId);
    return row?.code || '';
  } catch (e) {
    return '';
  }
}

function canWriteFinance(userId) {
  const code = getUserRoleCode(userId);
  return code === 'admin' || code === 'finance';
}

function listCategories(req, res) {
  try {
    res.json({ items: financeService.getCategories() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

function listFlows(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!userId || !userMgmtDao.isPrivilegedUser(userId)) {
      return res.status(403).json({ error: '仅财务/管理员/公司领导可查看流水明细' });
    }
    const projectId = String(req.query.projectId || '').trim();
    if (!projectId) return res.status(400).json({ error: '缺少 projectId' });
    const flows = financeService.listFlows(projectId, {
      year: req.query.year,
      month: req.query.month
    });
    res.json({ items: flows, summary: financeService.summarizeFlows(flows) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

function createFlow(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!canWriteFinance(userId)) {
      return res.status(403).json({ error: '仅财务或管理员可录入流水' });
    }
    const flow = financeService.createFlow({
      projectId: req.body?.projectId,
      flowType: req.body?.flowType,
      categoryKey: req.body?.categoryKey,
      amountWan: req.body?.amountWan,
      amountYuan: req.body?.amountYuan,
      occurDate: req.body?.occurDate,
      remark: req.body?.remark,
      user: { userid: userId, name: req.user?.name || '' }
    });
    res.status(201).json(flow);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

function reverseFlow(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!canWriteFinance(userId)) {
      return res.status(403).json({ error: '仅财务或管理员可冲正流水' });
    }
    const result = financeService.reverseFlow(req.params.id, {
      remark: req.body?.remark,
      occurDate: req.body?.occurDate,
      user: { userid: userId, name: req.user?.name || '' }
    });
    res.json(result);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

/** 某项目财务汇总（只读） */
function projectFinance(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!userId || !userMgmtDao.isPrivilegedUser(userId)) {
      return res.status(403).json({ error: '无权访问' });
    }
    const projectId = String(req.params.projectId || '').trim();
    const data = financeService.getProjectFinance(projectId);
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/** 新增费用类别（管理员/财务） */
function createCategory(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!canWriteFinance(userId)) return res.status(403).json({ error: '仅管理员或财务可维护费用类别' });
    const item = financeService.createCategory(req.body || {});
    res.status(201).json(item);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

/** 编辑费用类别（管理员/财务） */
function updateCategory(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!canWriteFinance(userId)) return res.status(403).json({ error: '仅管理员或财务可维护费用类别' });
    const item = financeService.updateCategory(req.params.key, req.body || {});
    res.json(item);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

/** 删除费用类别（已被流水使用则拒绝） */
function deleteCategory(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!canWriteFinance(userId)) return res.status(403).json({ error: '仅管理员或财务可维护费用类别' });
    res.json(financeService.deleteCategory(req.params.key));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

/**
 * 批量导入流水（辅助路径，走同一套校验）
 * body: { rows: [{ projectNo|项目编号, projectName|项目名称, flowType|发生类型, categoryKey|费用类别, amountYuan|金额(元)（兼容旧 amountWan|金额(万元)）, occurDate|发生日期, remark|备注 }] }
 */
function importFlows(req, res) {
  try {
    const userId = req.user?.userid || '';
    if (!canWriteFinance(userId)) return res.status(403).json({ error: '仅财务或管理员可导入流水' });
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) return res.status(400).json({ error: '导入数据为空' });
    if (rows.length > 2000) return res.status(400).json({ error: '单次最多导入 2000 行' });

    const db = require('../database/init').getDatabase();
    const categories = financeService.getCategories();
    const flowTypeAliases = {
      '开票': 'invoice', '到账': 'receipt', '成本': 'cost', '退付': 'refund',
      invoice: 'invoice', receipt: 'receipt', cost: 'cost', refund: 'refund'
    };
    const pick = (row, keys) => {
      for (const k of keys) {
        if (row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
      }
      return '';
    };

    let successCount = 0;
    const errors = [];
    rows.forEach((row, idx) => {
      try {
        const projectNo = String(pick(row, ['projectNo', '项目编号', '编号'])).trim();
        const projectName = String(pick(row, ['projectName', '项目名称'])).trim();
        let project = null;
        if (projectNo) project = db.prepare('SELECT id FROM projects WHERE project_no = ?').get(projectNo);
        if (!project && projectName) project = db.prepare('SELECT id FROM projects WHERE name = ?').get(projectName);
        if (!project) throw new Error(`找不到项目（${projectNo || projectName || '未填'}）`);

        const ftRaw = String(pick(row, ['flowType', '发生类型', '类型'])).trim();
        const flowType = flowTypeAliases[ftRaw] || flowTypeAliases[ftRaw.toLowerCase()] || ftRaw;
        const catRaw = String(pick(row, ['categoryKey', '费用类别', '类别'])).trim();
        const cat = categories.find((c) => c.key === catRaw || c.name === catRaw);
        if (!cat) throw new Error(`未知费用类别（${catRaw || '未填'}）`);

        let amountYuan = pick(row, ['amountYuan', '金额(元)', '金额（元）']);
        let amountWan = pick(row, ['amountWan', '金额(万元)', '金额（万元）']);
        if (String(amountYuan).trim() === '' && String(amountWan).trim() === '') {
          amountYuan = pick(row, ['金额']);
        }
        financeService.createFlow({
          projectId: project.id,
          flowType,
          categoryKey: cat.key,
          amountYuan,
          amountWan,
          occurDate: pick(row, ['occurDate', '发生日期', '日期']),
          remark: pick(row, ['remark', '备注']),
          user: { userid: userId, name: req.user?.name || '' }
        });
        successCount += 1;
      } catch (e) {
        errors.push({ row: idx + 1, error: e.message });
      }
    });
    res.json({ successCount, failedCount: errors.length, errors: errors.slice(0, 100) });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
}

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listFlows,
  createFlow,
  reverseFlow,
  projectFinance,
  importFlows
};
