/**
 * api.js - 后端 API 代理封装
 * 所有 API 调用通过后端代理，不再直接访问外部服务
 */
window.API = {

  /**
   * 账号密码登录（统一用户系统用户名）
   * @param {string} username - 统一用户用户名
   * @param {string} password
   * @returns {Promise<Object>} 用户信息 { id, username, name, role }
   */
  async login(username, password) {
    const result = await Http.post('/auth/login', { username, password });
    Http.saveToken(result.token);
    return result.user;
  },

  /**
   * 调用阿里百炼模型（通过后端代理）
   * @param {string} prompt - 用户提示词
   * @param {Object} [options] - 可选参数 { model, jsonMode }
   * @returns {Promise<Object|string>} 解析后的 JSON 对象或文本
   */
  async callModel(prompt, options = {}) {
    const result = await Http.post('/extract', { prompt, options });
    return result.data;
  },

  /**
   * 测试阿里百炼模型连接（通过后端代理）
   * @returns {Promise<{success: boolean, message: string}>}
   */
  async testConnection() {
    try {
      await this.callModel('请回复"连接成功"', { jsonMode: false });
      return { success: true, message: '连接成功' };
    } catch (error) {
      return { success: false, message: error.message };
    }
  },

  /**
   * 获取当前用户信息
   * @returns {Promise<Object>} { id, username, name, role }
   */
  async getUserInfo() {
    return Http.get('/auth/userinfo');
  },

  /**
   * 退出登录（作废统一登录会话）
   * 修改记录：2026-12-23
   */
  async logout() {
    return Http.post('/auth/logout', {});
  },

  /**
   * 修改密码
   * @param {string} oldPassword
   * @param {string} newPassword
   * @returns {Promise<Object>}
   */
  async changePassword(oldPassword, newPassword) {
    return Http.put('/auth/change-password', { oldPassword, newPassword });
  },

  /**
   * 获取归档目录模板
   * @returns {Promise<{ version: string, templates: Array }>}
   */
  async getArchiveTemplates() {
    return Http.get('/archive-templates');
  },

  /**
   * 管理员：清空并全量重建查询辅助表
   * @returns {Promise<{ success: boolean, projectCount: number, segmentCount: number, message: string }>}
   */
  async rebuildSearchIndex() {
    return Http.post('/projects/search-index/rebuild', {});
  },

  // ==========================================
  // 用户管理 API（管理员）
  // ==========================================

  async listDepartments() {
    return Http.get('/departments');
  },

  async createDepartment(data) {
    return Http.post('/departments', data);
  },

  async updateDepartment(id, data) {
    return Http.put('/departments/' + id, data);
  },

  async deleteDepartment(id) {
    return Http.del('/departments/' + id);
  },

  async listRoles() {
    return Http.get('/roles');
  },

  async createRole(data) {
    return Http.post('/roles', data);
  },

  async updateRole(id, data) {
    return Http.put('/roles/' + id, data);
  },

  async deleteRole(id) {
    return Http.del('/roles/' + id);
  },

  async listUsers(page = 1, pageSize = 20, keyword = '', departmentId = '') {
    let url = '/users?page=' + page + '&pageSize=' + pageSize;
    if (keyword) url += '&keyword=' + encodeURIComponent(keyword);
    if (departmentId) url += '&departmentId=' + encodeURIComponent(departmentId);
    return Http.get(url);
  },

  async createUser(data) {
    return Http.post('/users', data);
  },

  async updateUser(id, data) {
    return Http.put('/users/' + id, data);
  },

  async deleteUser(id) {
    return Http.del('/users/' + id);
  },

  async resetUserPassword(id, password) {
    return Http.put('/users/' + id + '/reset-password', { password });
  },

  // ==========================================
  // 归档提交相关 API
  // ==========================================

  /**
   * 提交项目审核
   * @param {string} projectId - 项目 ID
   * @param {Object} [body] - 可选请求体（多标段 segmentFormData 等）
   * @returns {Promise<Object>}
   */
  async requestReview(projectId, body = {}) {
    return Http.post('/submit/project/' + projectId + '/request-review', body);
  },

  /**
   * 审核不通过（管理员）
   * @param {string} projectId
   * @param {string} comment
   * @returns {Promise<Object>}
   */
  async rejectReview(projectId, comment) {
    return Http.post('/submit/project/' + projectId + '/reject', { comment });
  },

  /**
   * 审核通过并归档（管理员）
   * @param {string} projectId
   * @param {Object} [body]
   * @returns {Promise<Object>}
   */
  async approveElectronic(projectId, body = {}) {
    return Http.post('/submit/project/' + projectId + '/approve', body);
  },

  /**
   * 兼容旧调用名
   */
  async approveAndArchive(projectId, body = {}) {
    return this.approveElectronic(projectId, body);
  },

  /**
   * 完成纸质档核对（仅管理员）
   * @param {string} projectId
   * @param {{ comment?: string }} [body]
   * @returns {Promise<Object>}
   */
  async completePaperReview(projectId, body = {}) {
    return Http.post('/submit/project/' + projectId + '/paper-complete', body);
  },

  /**
   * 提交项目归档（兼容旧接口，管理员待审核归档）
   * @param {string} projectId - 项目 ID
   * @returns {Promise<Object>}
   */
  async submitProject(projectId, body = {}) {
    return Http.post('/submit/project/' + projectId, body);
  },

  /**
   * 获取归档列表（管理员）
   * @param {Object} [options]
   * @param {number} [options.page=1]
   * @param {number} [options.pageSize=50]
   * @param {string} [options.search='']
   * @param {string[]} [options.regions=[]]
   * @returns {Promise<Object>} { items, total, page, pageSize }
   */
  async getArchives({ page = 1, pageSize = 50, search = '', regions = [] } = {}) {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    if (search) params.set('search', search);
    for (const region of regions) {
      if (region) params.append('region', region);
    }
    const query = params.toString();
    return Http.get('/submit/archives' + (query ? '?' + query : ''));
  },

  /**
   * 懒加载归档项目附件（管理员）
   * @param {string} projectId
   * @param {number} segmentNo
   * @returns {Promise<Object>} { files }
   */
  async getArchiveProjectFiles(projectId, segmentNo) {
    return Http.get(
      '/submit/archives/' + encodeURIComponent(projectId)
      + '/files?segmentNo=' + encodeURIComponent(String(segmentNo))
    );
  },

  /**
   * 下载所选附件 ZIP（支持自动分包）
   * @param {string[]} fileIds
   * @returns {Promise<void>}
   */
  async downloadArchiveFilesZip(fileIds) {
    const result = await Http.postBlob('/submit/archives/download-zip', { fileIds });

    if (result.json && result.json.multiple) {
      const { totalPackages, packages } = result.json;
      for (let i = 0; i < packages.length; i++) {
        const pkg = await Http.postBlob('/submit/archives/download-zip-package', {
          fileIds: packages[i],
          packageIndex: i + 1,
          totalPackages
        });
        if (pkg.blob) {
          Http.downloadBlob(pkg.blob, pkg.filename);
        }
      }
      return { multiple: true, totalPackages };
    }

    if (result.blob) {
      Http.downloadBlob(result.blob, result.filename);
      return { multiple: false, totalPackages: 1 };
    }

    throw new Error('下载失败：未收到有效文件');
  },

  /**
   * 获取全部归档数据用于导出（管理员）
   * @returns {Promise<Array>}
   */
  async exportArchivesData() {
    return Http.get('/submit/export-excel');
  },

  // ==========================================
  // 合同台账 API（印花税，仅管理员）
  // ==========================================

  async listContracts({
    page = 1,
    pageSize = 50,
    search = '',
    paymentOnly = false,
    childOnly = false,
    missingCredit = false,
    frameworkOnly = false,
    company = '',
    province = ''
  } = {}) {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    if (search) params.set('search', search);
    if (paymentOnly) params.set('paymentOnly', '1');
    if (childOnly) params.set('childOnly', '1');
    if (missingCredit) params.set('missingCredit', '1');
    if (frameworkOnly) params.set('frameworkOnly', '1');
    if (company) params.set('company', company);
    if (province) params.set('province', province);
    return Http.get('/contracts?' + params.toString());
  },

  // ==========================================
  // 地域/分类 → 部门 规则配置
  // ==========================================
  async getDepartmentRules() {
    return Http.get('/department-rules');
  },

  async createDepartmentRule(data) {
    return Http.post('/department-rules', data);
  },

  async updateDepartmentRule(id, data) {
    return Http.put('/department-rules/' + encodeURIComponent(id), data);
  },

  async deleteDepartmentRule(id) {
    return Http.del('/department-rules/' + encodeURIComponent(id));
  },

  async createContract(data) {
    const payload = typeof data === 'string' ? { name: data } : (data || {});
    return Http.post('/contracts', payload);
  },

  async getContract(id) {
    return Http.get('/contracts/' + encodeURIComponent(id));
  },

  async updateContract(id, data) {
    const payload = typeof data === 'string' ? { name: data } : (data || {});
    return Http.put('/contracts/' + encodeURIComponent(id), payload);
  },

  async deleteContract(id) {
    return Http.del('/contracts/' + encodeURIComponent(id));
  },

  async searchContracts(q, limit = 20, { frameworkOnly = false } = {}) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    params.set('limit', String(limit));
    if (frameworkOnly) params.set('frameworkOnly', '1');
    return Http.get('/contracts/search?' + params.toString());
  },

  // ==========================================
  // 项目 ↔ 合同 弱关联（仅溯源参考，不参与统计）
  // ==========================================

  async listProjectContracts(projectId) {
    return Http.get('/projects/' + encodeURIComponent(projectId) + '/contracts');
  },

  async linkProjectContract(projectId, contractId) {
    return Http.post('/projects/' + encodeURIComponent(projectId) + '/contracts', { contractId });
  },

  async unlinkProjectContract(projectId, contractId) {
    return Http.del('/projects/' + encodeURIComponent(projectId) + '/contracts/' + encodeURIComponent(contractId));
  },

  async listContractProjects(contractId) {
    return Http.get('/contracts/' + encodeURIComponent(contractId) + '/projects');
  },

  // ==========================================
  // 项目看板（只读投影）
  // ==========================================
  async getBoardOverview({ category = '', departmentId = '', company = '', region = '', search = '' } = {}) {
    const params = new URLSearchParams();
    if (category) params.set('category', category);
    if (departmentId) params.set('departmentId', departmentId);
    if (company) params.set('company', company);
    if (region) params.set('region', region);
    if (search) params.set('search', search);
    const q = params.toString();
    return Http.get('/board/overview' + (q ? '?' + q : ''));
  },

  async getBoardProject(id) {
    return Http.get('/board/project/' + encodeURIComponent(id));
  },

  /**
   * 修改项目主数据（仅部门负责人 / 管理员；部门负责人仅限本部门项目）
   * @param {string} id
   * @param {Object} data 可编辑字段：clientUnit / projectManager / techManager / totalInvestment / contractAmount / entrustAmount / bidDocumentFee
   */
  async updateBoardProjectMaster(id, data) {
    return Http.put('/board/project/' + encodeURIComponent(id) + '/master', data);
  },

  async getBoardSettings() {
    return Http.get('/board/settings');
  },

  async saveBoardSettings(settings) {
    return Http.put('/board/settings', { settings });
  },

  // ==========================================
  // 财务流水（财务工作台）
  // ==========================================
  async getFinanceCategories() {
    return Http.get('/finance/categories');
  },

  async createFinanceCategory(data) {
    return Http.post('/finance/categories', data);
  },

  async updateFinanceCategory(key, data) {
    return Http.put('/finance/categories/' + encodeURIComponent(key), data);
  },

  async deleteFinanceCategory(key) {
    return Http.del('/finance/categories/' + encodeURIComponent(key));
  },

  async importFinanceFlows(rows) {
    return Http.post('/finance/flows/import', { rows });
  },

  async listFinanceFlows(projectId, { year = '', month = '' } = {}) {
    const params = new URLSearchParams();
    params.set('projectId', projectId);
    if (year) params.set('year', String(year));
    if (month) params.set('month', String(month));
    return Http.get('/finance/flows?' + params.toString());
  },

  async createFinanceFlow(data) {
    return Http.post('/finance/flows', data);
  },

  async reverseFinanceFlow(id, data) {
    return Http.post('/finance/flows/' + encodeURIComponent(id) + '/reverse', data);
  }
};
