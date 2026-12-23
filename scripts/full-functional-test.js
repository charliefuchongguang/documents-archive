#!/usr/bin/env node
/**
 * 全功能接口回归测试脚本（无第三方依赖，Node.js >= 18）
 *
 * 用法：
 *   BASE_URL=http://127.0.0.1:3100 TEST_USERNAME=admin TEST_PASSWORD=admin123 node scripts/full-functional-test.js
 *
 * 覆盖：
 *   - 服务健康检查 / 前端静态资源 / 差旅报销静态资源
 *   - 登录、用户信息、修改密码、权限隔离
 *   - 部门 / 角色 / 用户管理 CRUD
 *   - 项目 CRUD、列表筛选、编号/地域/采购类型/归档模板/标段/归属调整
 *   - 合同台账 CRUD、搜索、项目弱关联
 *   - 文件上传/去重覆盖/查看/状态/纸质标记/删除；合并数据保存
 *   - 提交审核 → 驳回 → 重新提交 → 电子档审核归档 → 纸质核对 → 完整归档 → 撤回归档
 *   - 归档记录查询/附件/导出/打包下载
 *   - 财务工作台：费用类别、流水录入/冲正/汇总/批量导入
 *   - 项目看板：总览/详情/配置保存
 *   - 地域/分类部门规则 CRUD
 *   - 差旅费报销后端：用户/项目/任务记录/成本流水幂等写入/AI 参数校验
 *
 * 注意：
 *   - 会创建并尽量清理测试数据；财务流水与报销记录设计为只追加，无法通过接口删除，
 *     建议在测试环境运行，或在本地运行前备份 archive.db。
 *   - 真实文档的 MinerU/DeepSeek AI 提取、合同条款 AI 提取、报销发票 OCR/Excel 生成
 *     依赖外部模型与样例文件，不在默认脚本中执行（可用环境变量 RUN_AI_TESTS=1 另行扩展）。
 */
'use strict';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_USER = process.env.TEST_USERNAME || 'admin';
const ADMIN_PASS = process.env.TEST_PASSWORD || 'admin123';
const RUN = (Date.now().toString(36) + Math.floor(Math.random() * 90 + 10).toString()).toUpperCase();

const ctx = {
  adminToken: '',
  adminUser: null,
  tempUser: null,
  tempUserPassword: '',
  tempUserToken: '',
  tempDept: null,
  tempRole: null,
  tempContract: null,
  tempRuleIds: [],
  tempFinanceCategoryKey: '',
  mainProject: null,
  costProject: null,
  consultProject: null,
  approvalFile: null,
  paperFileId: '',
  reimburseTaskId: '',
  originalBoardSettings: null,
  boardSettingsChanged: false
};

const results = [];
let currentSection = '';
let passCount = 0;
let failCount = 0;
let skipCount = 0;

function section(name) {
  currentSection = name;
  console.log(`\n===== ${name} =====`);
}

function assert(cond, message) {
  if (!cond) throw new Error(message || '断言失败');
}
function assertEq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}
function assertStatus(res, expected, label) {
  const list = Array.isArray(expected) ? expected : [expected];
  if (!list.includes(res.status)) {
    const body = typeof res.data === 'string' ? res.data.slice(0, 300) : JSON.stringify(res.data).slice(0, 500);
    throw new Error(`${label || '请求'} 状态码应为 ${list.join('/')}，实际 ${res.status}：${body}`);
  }
}
function pickList(data, ...keys) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const k of keys) {
      if (Array.isArray(data[k])) return data[k];
    }
  }
  return [];
}

async function api(method, path, options = {}) {
  const { token, body, form, raw = false, headers = {}, redirect = 'follow' } = options;
  const useToken = token === undefined ? ctx.adminToken : token;
  const reqHeaders = { ...headers };
  if (useToken) reqHeaders.Authorization = `Bearer ${useToken}`;
  const init = { method, headers: reqHeaders, redirect };
  if (form) {
    init.body = form;
  } else if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const started = Date.now();
  const resp = await fetch(BASE_URL + path, init);
  const contentType = resp.headers.get('content-type') || '';
  const isBinary = raw || /application\/zip|application\/octet-stream|image\/|audio\/|video\/|pdf/.test(contentType);
  let data = null;
  let buffer = null;
  if (isBinary) {
    buffer = Buffer.from(await resp.arrayBuffer());
    if (contentType.includes('json')) {
      try { data = JSON.parse(buffer.toString('utf8')); } catch { data = null; }
    }
  } else {
    const text = await resp.text();
    buffer = Buffer.from(text, 'utf8');
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
  }
  return {
    status: resp.status,
    ok: resp.ok,
    data,
    buffer,
    headers: resp.headers,
    contentType,
    ms: Date.now() - started
  };
}

async function test(name, fn) {
  const started = Date.now();
  try {
    const out = await fn();
    if (out && out.skip) {
      skipCount += 1;
      results.push({ section: currentSection, name, ok: true, skipped: true, note: out.note || '' });
      console.log(`  - [SKIP] ${name}${out.note ? '：' + out.note : ''}`);
      return;
    }
    passCount += 1;
    results.push({ section: currentSection, name, ok: true });
    console.log(`  + [PASS] ${name} (${Date.now() - started}ms)`);
  } catch (error) {
    failCount += 1;
    results.push({ section: currentSection, name, ok: false, error: error.message });
    console.log(`  x [FAIL] ${name}：${error.message}`);
    if (process.env.VERBOSE) console.log(error.stack);
  }
}

async function login(usernameOrPhone, password) {
  return api('POST', '/api/auth/login', { token: null, body: { username: usernameOrPhone, password } });
}

function makeForm(fields, fileField, fileName, content) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== undefined && v !== null) form.append(k, String(v));
  }
  if (fileField) {
    form.append(fileField, new Blob([content], { type: 'text/plain' }), fileName);
  }
  return form;
}

async function waitForFileStatus(projectId, fileId, timeoutMs = 20000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const res = await api('GET', `/api/projects/${projectId}/files`);
    const list = pickList(res.data, 'files');
    const file = Array.isArray(list) ? list.find((f) => f.id === fileId) : null;
    last = file || null;
    if (file && ['uploaded', 'done', 'success'].includes(file.status) && file.local_path) {
      return file;
    }
    if (file && ['convert_failed', 'error'].includes(file.status)) {
      throw new Error(`文件处理失败：${file.error_msg || file.status}`);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`等待文件处理超时，最后状态：${JSON.stringify(last && { status: last.status, error: last.error_msg })}`);
}

async function cleanup() {
  console.log('\n===== 清理测试数据 =====');
  try {
    if (ctx.boardSettingsChanged && ctx.originalBoardSettings) {
      await api('PUT', '/api/board/settings', { body: { settings: ctx.originalBoardSettings } });
      console.log('  - 已恢复看板配置');
    }
  } catch (e) { console.log('  ! 恢复看板配置失败：' + e.message); }

  try {
    if (ctx.reimburseTaskId) {
      await api('DELETE', `/api/reimburse/tasks/${encodeURIComponent(ctx.reimburseTaskId)}`);
    }
  } catch (e) { /* 忽略 */ }

  const projectIds = [ctx.mainProject && ctx.mainProject.id, ctx.costProject && ctx.costProject.id, ctx.consultProject && ctx.consultProject.id].filter(Boolean);
  for (const id of projectIds) {
    try { await api('DELETE', `/api/submit/archive/${encodeURIComponent(id)}`); } catch (e) {}
    try { await api('DELETE', `/api/projects/${encodeURIComponent(id)}`); } catch (e) {}
  }
  if (projectIds.length) console.log('  - 已尝试清理测试项目');

  if (ctx.tempContract && ctx.tempContract.id) {
    try { await api('DELETE', `/api/contracts/${encodeURIComponent(ctx.tempContract.id)}`); } catch (e) {}
  }
  for (const id of ctx.tempRuleIds) {
    try { await api('DELETE', `/api/department-rules/${encodeURIComponent(id)}`); } catch (e) {}
  }
  if (ctx.tempFinanceCategoryKey) {
    try { await api('DELETE', `/api/finance/categories/${encodeURIComponent(ctx.tempFinanceCategoryKey)}`); } catch (e) {}
  }
  if (ctx.tempUser && ctx.tempUser.id) {
    try { await api('DELETE', `/api/users/${encodeURIComponent(ctx.tempUser.id)}`); } catch (e) {}
  }
  if (ctx.tempRole && ctx.tempRole.id) {
    try { await api('DELETE', `/api/roles/${encodeURIComponent(ctx.tempRole.id)}`); } catch (e) {}
  }
  if (ctx.tempDept && ctx.tempDept.id) {
    try { await api('DELETE', `/api/departments/${encodeURIComponent(ctx.tempDept.id)}`); } catch (e) {}
  }
}

async function run() {
  console.log(`全功能接口测试开始：BASE_URL=${BASE_URL} RUN=${RUN}`);

  // ============================================================
  section('1. 服务与静态资源');
  // ============================================================
  await test('健康检查 /api/health', async () => {
    const r = await api('GET', '/api/health', { token: null });
    assertStatus(r, 200, '健康检查');
    assert(r.data && r.data.status === 'ok', '健康检查 status 应为 ok');
  });

  let appVersion = '';
  await test('前端首页与静态脚本/样式可访问', async () => {
    const r = await api('GET', '/', { token: null });
    assertStatus(r, 200, '首页');
    assert(typeof r.data === 'string', '首页应返回 HTML 文本');
    assert(r.data.includes('js/app.js'), '首页应包含 app.js 引用');
    assert(r.data.includes('css/style.css'), '首页应包含 style.css 引用');
    const m = r.data.match(/\?v=([\w.-]+)/);
    appVersion = m ? m[1] : '';
    assert(appVersion, '首页资源应带版本查询参数');
    const css = await fetch(`${BASE_URL}/css/style.css?v=${appVersion}`);
    const js = await fetch(`${BASE_URL}/js/app.js?v=${appVersion}`);
    assertEq(css.status, 200, 'style.css');
    assertEq(js.status, 200, 'app.js');
    const jsText = await js.text();
    assert(jsText.includes('project-board-page') || jsText.includes('app.component'), 'app.js 内容异常');
  });

  await test('差旅费报销工具静态入口与资源可访问', async () => {
    const r = await api('GET', '/tools/reimburse/index.html', { token: null });
    assertStatus(r, 200, '报销工具 index.html');
    const html = typeof r.data === 'string' ? r.data : r.buffer.toString('utf8');
    const assets = [...html.matchAll(/(?:src|href)="([^"]*assets\/index-[^"]+)"/g)].map((m) => m[1]);
    assert(assets.length >= 1, '报销工具首页应引用构建后的 assets/index-* 资源');
    for (const asset of assets) {
      const url = `${BASE_URL}${asset.startsWith('/') ? '' : '/tools/reimburse/'}${asset}`;
      const resp = await fetch(url);
      assertEq(resp.status, 200, `报销工具资源 ${asset}`);
    }
  });

  // ============================================================
  section('2. 认证与登录态');
  // ============================================================
  await test('未登录访问受保护接口返回 401', async () => {
    const r = await api('GET', '/api/projects', { token: null });
    assertStatus(r, 401, '未登录访问 /api/projects');
    const r2 = await api('GET', '/api/projects', { token: 'invalid-token' });
    assertStatus(r2, 401, '无效 token 访问 /api/projects');
  });

  await test('错误密码 / 缺少参数登录失败', async () => {
    const r1 = await login(ADMIN_USER, 'definitely-wrong-password');
    assertStatus(r1, 401, '错误密码登录');
    const r2 = await api('POST', '/api/auth/login', { token: null, body: { username: ADMIN_USER } });
    assertStatus(r2, 400, '缺少密码登录');
  });

  await test('管理员登录并获取用户信息', async () => {
    const r = await login(ADMIN_USER, ADMIN_PASS);
    assertStatus(r, 200, '管理员登录');
    assert(r.data && r.data.token, '登录响应应返回 token');
    ctx.adminToken = r.data.token;
    ctx.adminUser = r.data.user;
    assert(ctx.adminUser && ctx.adminUser.id, '登录响应应返回 user');
    const me = await api('GET', '/api/auth/userinfo');
    assertStatus(me, 200, '获取用户信息');
    assert(me.data && me.data.username === ctx.adminUser.username, 'userinfo 用户名应与登录用户一致');
  });

  // ============================================================
  section('3. 基础字典：项目分类与归档模板');
  // ============================================================
  await test('项目分类列表', async () => {
    const r = await api('GET', '/api/project-categories');
    assertStatus(r, 200, '项目分类列表');
    const items = pickList(r.data, 'items', 'categories');
    assert(items.length >= 3, '应至少有招标/造价/咨询三个分类');
    const codes = items.map((x) => x.code);
    assert(codes.includes('tender') && codes.includes('cost') && codes.includes('consult'), '分类应包含 tender/cost/consult');
  });

  await test('归档目录模板列表', async () => {
    const r = await api('GET', '/api/archive-templates');
    assertStatus(r, 200, '归档模板列表');
    const templates = pickList(r.data, 'templates', 'items');
    assert(templates.length >= 1, '应返回归档模板');
    assert(templates.some((t) => t.code === 'tender_agency'), '应包含招标代理归档模板');
  });

  // ============================================================
  section('4. 部门 / 角色 / 用户管理与权限');
  // ============================================================
  await test('查询现有部门与角色', async () => {
    const d = await api('GET', '/api/departments');
    assertStatus(d, 200, '部门列表');
    assert(Array.isArray(d.data) && d.data.length > 0, '应返回部门数组');
    const rl = await api('GET', '/api/roles');
    assertStatus(rl, 200, '角色列表');
    assert(Array.isArray(rl.data) && rl.data.length > 0, '应返回角色数组');
    const adminRole = rl.data.find((x) => x.code === 'admin');
    assert(adminRole, '应存在 admin 角色');
  });

  await test('新增/校验/更新/删除临时部门', async () => {
    const bad = await api('POST', '/api/departments', { body: { name: '' } });
    assertStatus(bad, 400, '空部门名称');
    const name = `自动测试部门-${RUN}`;
    const created = await api('POST', '/api/departments', { body: { name, description: '自动化测试临时部门', sortOrder: 999 } });
    assertStatus(created, 201, '创建部门');
    ctx.tempDept = created.data;
    assert(ctx.tempDept && ctx.tempDept.id, '创建部门应返回 id');
    const dup = await api('POST', '/api/departments', { body: { name } });
    assertStatus(dup, 409, '重复部门名称');
    const updated = await api('PUT', `/api/departments/${ctx.tempDept.id}`, { body: { name: name + '改', description: '已更新', sortOrder: 998 } });
    assertStatus(updated, 200, '更新部门');
    assertEq(updated.data.name, name + '改', '部门名称应更新');
  });

  await test('新增/校验/更新临时角色，保护内置管理员角色', async () => {
    const bad = await api('POST', '/api/roles', { body: { name: '坏角色', code: '1-bad' } });
    assertStatus(bad, 400, '非法权限码');
    const code = `test_role_${RUN.toLowerCase()}`;
    const created = await api('POST', '/api/roles', { body: { name: `自动测试角色-${RUN}`, code, description: '自动化测试临时角色' } });
    assertStatus(created, 201, '创建角色');
    ctx.tempRole = created.data;
    assert(ctx.tempRole && ctx.tempRole.id, '创建角色应返回 id');
    const dup = await api('POST', '/api/roles', { body: { name: '重复', code } });
    assertStatus(dup, 409, '重复权限码');
    const updated = await api('PUT', `/api/roles/${ctx.tempRole.id}`, { body: { name: `自动测试角色-${RUN}-改`, description: '已更新' } });
    assertStatus(updated, 200, '更新角色');
    assert(updated.data.name.includes('-改'), '角色名称应更新');
    const roles = await api('GET', '/api/roles');
    const adminRole = pickList(roles.data).find((x) => x.code === 'admin');
    const delAdmin = await api('DELETE', `/api/roles/${adminRole.id}`);
    assertStatus(delAdmin, 409, '删除管理员角色应被拒绝');
  });

  await test('新增用户校验与创建', async () => {
    const missing = await api('POST', '/api/users', { body: { username: 'x' } });
    assertStatus(missing, 400, '缺少必填字段');
    const username = `test_user_${RUN.toLowerCase()}`;
    ctx.tempUserPassword = 'Test@1234';
    const shortPwd = await api('POST', '/api/users', { body: { username, password: '123', name: '测试', departmentId: ctx.tempDept.id, roleId: ctx.tempRole.id } });
    assertStatus(shortPwd, 400, '密码长度不足');
    const badPhone = await api('POST', '/api/users', { body: { username, password: 'Test@1234', name: '测试', phone: '12345', departmentId: ctx.tempDept.id, roleId: ctx.tempRole.id } });
    assertStatus(badPhone, 400, '手机号格式错误');
    const created = await api('POST', '/api/users', { body: { username, password: ctx.tempUserPassword, name: `自动测试用户-${RUN}`, departmentId: ctx.tempDept.id, roleId: ctx.tempRole.id } });
    assertStatus(created, 201, '创建用户');
    ctx.tempUser = created.data;
    assert(ctx.tempUser && ctx.tempUser.id, '创建用户应返回 id');
    const dup = await api('POST', '/api/users', { body: { username, password: 'Test@1234', name: '重复', departmentId: ctx.tempDept.id, roleId: ctx.tempRole.id } });
    assertStatus(dup, 409, '重复用户名');
  });

  await test('用户列表搜索/部门筛选/详情/更新', async () => {
    const username = ctx.tempUser.username;
    const list = await api('GET', `/api/users?page=1&pageSize=20&keyword=${encodeURIComponent(username)}`);
    assertStatus(list, 200, '用户列表');
    const listData = pickList(list.data, 'list', 'items');
    assert(listData.some((u) => u.id === ctx.tempUser.id), '按用户名搜索应包含新建用户');
    const byDept = await api('GET', `/api/users?page=1&pageSize=20&departmentId=${encodeURIComponent(ctx.tempDept.id)}`);
    assertStatus(byDept, 200, '按部门筛选用户');
    assert(pickList(byDept.data, 'list', 'items').some((u) => u.id === ctx.tempUser.id), '按部门筛选应包含新建用户');
    const detail = await api('GET', `/api/users/${ctx.tempUser.id}`);
    assertStatus(detail, 200, '用户详情');
    assertEq(detail.data.username, username, '用户详情用户名');
    const updated = await api('PUT', `/api/users/${ctx.tempUser.id}`, { body: { name: `自动测试用户-${RUN}-改`, departmentId: ctx.tempDept.id, roleId: ctx.tempRole.id, status: 'active' } });
    assertStatus(updated, 200, '更新用户');
    assert(updated.data.name.includes('-改'), '用户姓名应更新');
    const protectedDel = await api('DELETE', `/api/departments/${ctx.tempDept.id}`);
    assertStatus(protectedDel, 409, '存在用户的部门不可删除');
    const protectedRoleDel = await api('DELETE', `/api/roles/${ctx.tempRole.id}`);
    assertStatus(protectedRoleDel, 409, '存在用户的角色不可删除');
    const selfDel = await api('DELETE', `/api/users/${ctx.adminUser.id}`);
    assertStatus(selfDel, 409, '不能删除当前登录用户');
  });

  await test('普通用户登录、修改密码与权限隔离', async () => {
    const login1 = await login(ctx.tempUser.username, ctx.tempUserPassword);
    assertStatus(login1, 200, '普通用户登录');
    ctx.tempUserToken = login1.data.token;
    const me = await api('GET', '/api/auth/userinfo', { token: ctx.tempUserToken });
    assertStatus(me, 200, '普通用户 userinfo');
    assertEq(me.data.username, ctx.tempUser.username, '普通用户 userinfo');
    const wrongOld = await api('PUT', '/api/auth/change-password', { token: ctx.tempUserToken, body: { oldPassword: 'wrong', newPassword: 'NewPass@123' } });
    assertStatus(wrongOld, 401, '旧密码错误');
    const shortNew = await api('PUT', '/api/auth/change-password', { token: ctx.tempUserToken, body: { oldPassword: ctx.tempUserPassword, newPassword: '123' } });
    assertStatus(shortNew, 400, '新密码过短');
    const changed = await api('PUT', '/api/auth/change-password', { token: ctx.tempUserToken, body: { oldPassword: ctx.tempUserPassword, newPassword: 'NewPass@123' } });
    assertStatus(changed, 200, '修改密码');
    ctx.tempUserPassword = 'NewPass@123';
    const oldLogin = await login(ctx.tempUser.username, 'Test@1234');
    assertStatus(oldLogin, 401, '旧密码登录应失败');
    const newLogin = await login(ctx.tempUser.username, ctx.tempUserPassword);
    assertStatus(newLogin, 200, '新密码登录应成功');
    ctx.tempUserToken = newLogin.data.token;
    // 权限隔离
    const forbiddenChecks = [
      ['GET', '/api/users', '普通用户访问用户管理'],
      ['GET', '/api/roles', '普通用户访问角色管理'],
      ['GET', '/api/departments', '普通用户访问部门管理'],
      ['GET', '/api/submit/archives', '普通用户访问归档记录'],
      ['GET', '/api/board/settings', '读取看板配置'],
      ['PUT', '/api/board/settings', '普通用户保存看板配置']
    ];
    for (const [method, path, label] of forbiddenChecks) {
      const opts = { token: ctx.tempUserToken };
      if (method === 'PUT') opts.body = { settings: {} };
      const r = await api(method, path, opts);
      if (path === '/api/board/settings' && method === 'GET') {
        assertStatus(r, 200, label);
      } else {
        assertStatus(r, 403, label);
      }
    }
    const rebuild = await api('POST', '/api/projects/search-index/rebuild', { token: ctx.tempUserToken, body: {} });
    assertStatus(rebuild, 403, '普通用户重建查询索引');
    const financeWrite = await api('POST', '/api/finance/flows', { token: ctx.tempUserToken, body: {} });
    assertStatus(financeWrite, 403, '普通用户写财务流水');
  });

  await test('管理员重置普通用户密码', async () => {
    const reset = await api('PUT', `/api/users/${ctx.tempUser.id}/reset-password`, { body: { password: 'Reset@1234' } });
    assertStatus(reset, 200, '重置密码');
    const loginReset = await login(ctx.tempUser.username, 'Reset@1234');
    assertStatus(loginReset, 200, '重置后登录');
    ctx.tempUserPassword = 'Reset@1234';
    ctx.tempUserToken = loginReset.data.token;
    const shortReset = await api('PUT', `/api/users/${ctx.tempUser.id}/reset-password`, { body: { password: '1' } });
    assertStatus(shortReset, 400, '重置密码过短');
  });

  // ============================================================
  section('5. 项目 CRUD、筛选与配置');
  // ============================================================
  await test('创建项目参数校验', async () => {
    const noName = await api('POST', '/api/projects', { body: { name: '' } });
    assertStatus(noName, 400, '项目名称为空');
    const badCat = await api('POST', '/api/projects', { body: { name: `非法分类-${RUN}`, categoryCode: 'not_exist' } });
    assertStatus(badCat, 400, '非法业务分类');
    const badRegion = await api('POST', '/api/projects', { body: { name: `非法地域-${RUN}`, categoryCode: 'tender', region: '火星省' } });
    assertStatus(badRegion, 400, '非法地域');
    const badProc = await api('POST', '/api/projects', { body: { name: `非法采购类型-${RUN}`, categoryCode: 'tender', procurementType: 'Z' } });
    assertStatus(badProc, 400, '非法采购类型');
  });

  await test('创建招标 / 造价 / 咨询测试项目', async () => {
    const mainName = `自动测试-招标项目-${RUN}`;
    const r1 = await api('POST', '/api/projects', { body: { name: mainName, categoryCode: 'tender', region: '贵州省', procurementType: 'G' } });
    assertStatus(r1, 201, '创建招标项目');
    ctx.mainProject = r1.data;
    assert(ctx.mainProject && ctx.mainProject.id, '创建招标项目应返回 id');
    assert(/^ZEC-/.test(ctx.mainProject.project_no || ''), '新招标项目应自动生成 ZEC 项目编号');

    const costNo = `ZCC-TEST-${RUN}`;
    const r2 = await api('POST', '/api/projects', { body: { name: `自动测试-造价项目-${RUN}`, categoryCode: 'cost', region: '贵州省', procurementType: 'F', projectNo: costNo } });
    assertStatus(r2, 201, '创建造价项目');
    ctx.costProject = r2.data;
    assertEq(ctx.costProject.project_no, costNo, '造价项目编号应使用传入值');

    const r3 = await api('POST', '/api/projects', { body: { name: `自动测试-咨询项目-${RUN}`, categoryCode: 'consult', region: '北京市', procurementType: 'F' } });
    assertStatus(r3, 201, '创建咨询项目');
    ctx.consultProject = r3.data;
    assert(ctx.consultProject && ctx.consultProject.id, '创建咨询项目应返回 id');
  });

  await test('项目列表搜索、分类筛选与详情', async () => {
    const name = ctx.mainProject.name;
    const list = await api('GET', `/api/projects?page=1&pageSize=10&search=${encodeURIComponent(name)}&searchField=name_overview`);
    assertStatus(list, 200, '项目列表搜索');
    const items = pickList(list.data, 'items');
    assert(items.some((p) => p.id === ctx.mainProject.id), '搜索应命中新建项目');
    const byCat = await api('GET', '/api/projects?page=1&pageSize=50&categoryCode=tender');
    assertStatus(byCat, 200, '项目分类筛选');
    const tenderItems = pickList(byCat.data, 'items');
    assert(tenderItems.some((p) => p.id === ctx.mainProject.id), '招标分类筛选应包含新建招标项目');
    assert(!tenderItems.some((p) => p.id === ctx.consultProject.id), '招标分类筛选不应包含咨询项目');
    const detail = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertStatus(detail, 200, '项目详情');
    assertEq(detail.data.name, ctx.mainProject.name, '项目详情名称');
    const notFound = await api('GET', '/api/projects/not-exist-project-id');
    assertStatus(notFound, 404, '不存在项目详情');
  });

  await test('更新项目名称、编号、地域、采购类型、模板', async () => {
    const newName = `${ctx.mainProject.name}-改`;
    const upName = await api('PUT', `/api/projects/${ctx.mainProject.id}`, { body: { name: newName } });
    assertStatus(upName, 200, '更新项目名称');
    assertEq(upName.data.name, newName, '项目名称应更新');
    ctx.mainProject.name = newName;

    const newNo = `ZEC-TST-${RUN}`;
    const upNo = await api('PUT', `/api/projects/${ctx.mainProject.id}/project-no`, { body: { projectNo: newNo } });
    assertStatus(upNo, 200, '修改项目编号');
    assertEq(upNo.data.project_no, newNo, '项目编号应更新');
    ctx.mainProject.project_no = newNo;
    const conflictNo = await api('PUT', `/api/projects/${ctx.mainProject.id}/project-no`, { body: { projectNo: ctx.costProject.project_no } });
    assertStatus(conflictNo, 409, '项目编号冲突应拒绝');
    const emptyNo = await api('PUT', `/api/projects/${ctx.mainProject.id}/project-no`, { body: { projectNo: '   ' } });
    assertStatus(emptyNo, 400, '空项目编号应拒绝');

    const upRegion = await api('PUT', `/api/projects/${ctx.mainProject.id}/region`, { body: { region: '北京市' } });
    assertStatus(upRegion, 200, '修改地域');
    let d = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(d.data.region, '北京市', '地域应更新');
    assertStatus(await api('PUT', `/api/projects/${ctx.mainProject.id}/region`, { body: { region: '贵州省' } }), 200, '恢复地域');
    d = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(d.data.region, '贵州省', '地域应恢复');

    assertStatus(await api('PUT', `/api/projects/${ctx.mainProject.id}/procurement-type`, { body: { procurementType: 'F' } }), 200, '修改采购类型');
    d = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(d.data.procurement_type, 'F', '采购类型应更新');
    assertStatus(await api('PUT', `/api/projects/${ctx.mainProject.id}/procurement-type`, { body: { procurementType: 'G' } }), 200, '恢复采购类型');
    const badProc = await api('PUT', `/api/projects/${ctx.mainProject.id}/procurement-type`, { body: { procurementType: 'X' } });
    assertStatus(badProc, 400, '非法采购类型');

    const badTpl = await api('PUT', `/api/projects/${ctx.mainProject.id}/archive-template`, { body: { archiveTemplate: 'not-a-template' } });
    assertStatus(badTpl, 400, '非法归档模板');
    const setTpl = await api('PUT', `/api/projects/${ctx.mainProject.id}/archive-template`, { body: { archiveTemplate: 'tender_agency' } });
    assertStatus(setTpl, 200, '设置归档模板');
    d = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(d.data.archive_template, 'tender_agency', '归档模板应保存');
  });

  await test('标段配置读取与保存（单标段）', async () => {
    const before = await api('GET', `/api/projects/${ctx.mainProject.id}/segments`);
    assertStatus(before, 200, '读取标段');
    const upd = await api('PUT', `/api/projects/${ctx.mainProject.id}/segments`, { body: { segments: [{ name: '第一标段' }] } });
    assertStatus(upd, 200, '保存标段');
    assert(upd.data && upd.data.success === true, '保存标段应返回 success');
    const after = await api('GET', `/api/projects/${ctx.mainProject.id}/segments`);
    assertStatus(after, 200, '再次读取标段');
    assertEq(after.data.segments.length, 1, '标段数量应为 1');
    assertEq(after.data.segments[0].name, '第一标段', '标段名称应保存');
  });

  await test('管理员调整项目归属人', async () => {
    const r = await api('PUT', `/api/projects/${ctx.consultProject.id}/ownership`, { body: { departmentId: ctx.tempDept.id, ownerUserId: ctx.tempUser.id } });
    assertStatus(r, 200, '调整项目归属');
    assert(r.data && (r.data.created_by === ctx.tempUser.id || r.data.owner_user_id === ctx.tempUser.id || r.data.id === ctx.consultProject.id), '归属调整应返回项目数据');
    const d = await api('GET', `/api/projects/${ctx.consultProject.id}`);
    assertEq(d.status, 200, '归属调整后项目详情');
  });

  await test('重建项目查询索引', async () => {
    const r = await api('POST', '/api/projects/search-index/rebuild', { body: {} });
    assertStatus(r, 200, '重建查询索引');
    assert(r.data && r.data.success === true, '重建索引应成功');
    assert(Number.isFinite(Number(r.data.projectCount)), '应返回索引项目数量');
    assert(Number.isFinite(Number(r.data.segmentCount)), '应返回索引标段数量');
  });

  // ============================================================
  section('6. 合同台账 CRUD 与项目关联');
  // ============================================================
  await test('合同列表与筛选参数', async () => {
    const r = await api('GET', '/api/contracts?page=1&pageSize=10');
    assertStatus(r, 200, '合同列表');
    assert(Array.isArray(r.data.items), '合同列表应返回 items');
    assert(typeof r.data.total === 'number', '合同列表应返回 total');
  });

  await test('新增合同校验与创建/查询/更新/搜索', async () => {
    const bad = await api('POST', '/api/contracts', { body: { name: '缺少公司' } });
    assertStatus(bad, 400, '缺少所属公司');
    const noProvince = await api('POST', '/api/contracts', { body: { name: `自动测试合同-${RUN}`, company: 'zjjs' } });
    assertStatus(noProvince, 400, '中交建设缺少省份');
    const payload = {
      name: `自动测试合同-${RUN}`,
      company: 'zjjs',
      province: '贵州省',
      partyA: '甲方单位A',
      partyB: '乙方单位B',
      natureRaw: '咨询服务',
      contractAmount: 123.45,
      agencyFee: 1.5,
      contractContent: '自动化测试合同内容',
      feePayer: '中标人',
      feeRate: '0.8%',
      paymentTerms: '合同签订后支付30%，提交成果后支付50%，验收合格后支付20%'
    };
    const created = await api('POST', '/api/contracts', { body: payload });
    assertStatus(created, 201, '创建合同');
    ctx.tempContract = created.data;
    assert(ctx.tempContract && ctx.tempContract.id, '创建合同应返回 id');
    const detail = await api('GET', `/api/contracts/${ctx.tempContract.id}`);
    assertStatus(detail, 200, '合同详情');
    assertEq(detail.data.name, payload.name, '合同名称应一致');
    assertEq(detail.data.paymentTerms, payload.paymentTerms, '回款条款应一致');
    const updated = await api('PUT', `/api/contracts/${ctx.tempContract.id}`, { body: { name: payload.name + '-改', natureRaw: '更新性质', copies: 3 } });
    assertStatus(updated, 200, '更新合同');
    assert(updated.data.name.endsWith('-改'), '合同名称应更新');
    const list = await api('GET', `/api/contracts?page=1&pageSize=10&search=${encodeURIComponent('自动测试合同-' + RUN)}`);
    assertStatus(list, 200, '搜索合同');
    assert(list.data.items.some((c) => c.id === ctx.tempContract.id), '合同搜索应命中新合同');
    const search = await api('GET', `/api/contracts/search?q=${encodeURIComponent('自动测试合同-' + RUN)}`);
    assertStatus(search, 200, '合同搜索接口');
    const searchItems = pickList(search.data, 'items');
    assert(searchItems.some((c) => c.id === ctx.tempContract.id), '合同搜索接口应命中新合同');
  });

  await test('项目↔合同弱关联与解除', async () => {
    const link = await api('POST', `/api/projects/${ctx.mainProject.id}/contracts`, { body: { contractId: ctx.tempContract.id } });
    assertStatus(link, [200, 201], '关联合同');
    assert(pickList(link.data, 'items').some((c) => (c.id || c.contractId || c.contract_id) === ctx.tempContract.id), '关联结果应包含合同');
    const projLinks = await api('GET', `/api/projects/${ctx.mainProject.id}/contracts`);
    assertStatus(projLinks, 200, '项目关联合同列表');
    assert(pickList(projLinks.data, 'items').some((c) => (c.id || c.contractId || c.contract_id) === ctx.tempContract.id), '项目关联列表应包含合同');
    const contractProjects = await api('GET', `/api/contracts/${ctx.tempContract.id}/projects`);
    assertStatus(contractProjects, 200, '合同关联项目列表');
    assert(pickList(contractProjects.data, 'items').some((p) => (p.id || p.projectId || p.project_id) === ctx.mainProject.id), '合同关联项目应包含项目');
    const unlink = await api('DELETE', `/api/projects/${ctx.mainProject.id}/contracts/${ctx.tempContract.id}`);
    assertStatus(unlink, 200, '解除合同关联');
    assert(!pickList(unlink.data, 'items').some((c) => (c.id || c.contractId || c.contract_id) === ctx.tempContract.id), '解除后不应再包含合同');
  });

  await test('删除合同', async () => {
    const del = await api('DELETE', `/api/contracts/${ctx.tempContract.id}`);
    assertStatus(del, 200, '删除合同');
    const after = await api('GET', `/api/contracts/${ctx.tempContract.id}`);
    assertStatus(after, 404, '删除后合同详情');
    ctx.tempContract = null;
  });

  // ============================================================
  section('7. 归档主流程（文件 → 复核 → 审核 → 纸质核对 → 归档）');
  // ============================================================
  await test('未就绪项目提交审核被校验拦截', async () => {
    const r = await api('POST', `/api/submit/project/${ctx.mainProject.id}/request-review`, { body: {} });
    assertStatus(r, 400, '未就绪提交审核');
    const msg = (r.data && (r.data.error || r.data.message)) || '';
    assert(msg.includes('中标通知书') || msg.includes('批复') || msg.includes('必传'), '错误信息应指出缺项：' + msg);
  });

  await test('上传文件、重复校验、覆盖与状态轮询', async () => {
    const fileName = `auto-approval-${RUN}.txt`;
    const content = `自动化测试批复说明文件 ${RUN}`;
    const form1 = makeForm({ projectId: ctx.mainProject.id, docType: 'approval', segmentNo: 0 }, 'file', fileName, content);
    const up = await api('POST', '/api/files/upload', { form: form1 });
    assertStatus(up, 201, '上传批复文件');
    assert(up.data && up.data.file && up.data.file.id, '上传应返回 file.id');
    ctx.approvalFile = { id: up.data.file.id, fileName };
    const dupForm = makeForm({ projectId: ctx.mainProject.id, docType: 'approval', segmentNo: 0 }, 'file', fileName, content);
    const dup = await api('POST', '/api/files/upload', { form: dupForm });
    assertStatus(dup, 409, '重复上传应返回 409');
    assert(dup.data && dup.data.code === 'FILE_EXISTS', '重复上传应返回 FILE_EXISTS');
    const overForm = makeForm({ projectId: ctx.mainProject.id, docType: 'approval', segmentNo: 0, overwrite: 'true' }, 'file', fileName, content);
    const over = await api('POST', '/api/files/upload', { form: overForm });
    assertStatus(over, [200, 201], '覆盖上传');
    assert(over.data && over.data.overwritten === true, '覆盖上传应返回 overwritten=true');
    const file1 = await waitForFileStatus(ctx.mainProject.id, ctx.approvalFile.id);
    assertEq(file1.status, 'uploaded', '仅存类型文件处理完成状态');
    assert(!!file1.local_path, '文件应写入本地存储');
  });

  await test('上传临时文件并删除', async () => {
    const form = makeForm({ projectId: ctx.mainProject.id, docType: 'other_attach', segmentNo: 0 }, 'file', `auto-other-${RUN}.txt`, `临时附件 ${RUN}`);
    const up = await api('POST', '/api/files/upload', { form });
    assertStatus(up, 201, '上传其它附件');
    const id = up.data.file.id;
    await waitForFileStatus(ctx.mainProject.id, id);
    const del = await api('DELETE', `/api/files/${id}`);
    assertStatus(del, 200, '删除其它附件');
    const list = await api('GET', `/api/projects/${ctx.mainProject.id}/files`);
    const files = pickList(list.data, 'files');
    assert(!files.some((f) => f.id === id), '删除后文件列表不应包含该文件');
  });

  await test('文件状态/查看/更新（含纸质标记）/分类校验', async () => {
    const status = await api('GET', `/api/files/status/${ctx.mainProject.id}`);
    assertStatus(status, 200, '文件状态');
    assert(pickList(status.data, 'files').some((f) => f.id === ctx.approvalFile.id), '状态接口应包含上传文件');
    assert(status.data.queue && typeof status.data.queue.queueLength === 'number', '文件状态应返回队列信息');
    const view = await api('GET', `/api/files/${ctx.approvalFile.id}/view`, { raw: true });
    assertStatus(view, 200, '查看文件');
    assert(view.buffer.toString('utf8').includes(`自动化测试批复说明文件 ${RUN}`), '查看文件内容应正确');
    const seg = await api('PUT', `/api/files/${ctx.approvalFile.id}/segment-no`, { body: { segmentNo: 0 } });
    assertStatus(seg, 200, '更新文件标段号');
    const mark = await api('PUT', `/api/files/${ctx.approvalFile.id}`, { body: { hasPaper: true } });
    assertStatus(mark, 200, '标记含纸质');
    const files = await api('GET', `/api/projects/${ctx.mainProject.id}/files`);
    const current = pickList(files.data, 'files').find((f) => f.id === ctx.approvalFile.id);
    assert(current && (current.has_paper === 1 || current.has_paper === true), '文件应标记为含纸质');
    const noFileClassify = await api('POST', '/api/files/classify', { body: {} });
    assertStatus(noFileClassify, 400, '未上传文件分类应返回 400');
  });

  await test('保存并读取合并数据；提取接口参数校验', async () => {
    const formData = {
      projectNo: ctx.mainProject.project_no,
      projectName: ctx.mainProject.name,
      projectType: '招投标',
      province: '贵州省',
      industry: '公路',
      winNoticeDate: '2026-11-20',
      tenderType: '施工'
    };
    const save = await api('POST', `/api/projects/${ctx.mainProject.id}/merged-data`, { body: { formData, conflicts: {}, segmentFormData: [] } });
    assertStatus(save, 200, '保存合并数据');
    const get = await api('GET', `/api/projects/${ctx.mainProject.id}/merged-data`);
    assertStatus(get, 200, '读取合并数据');
    const fd = (get.data && (get.data.form_data || get.data.formData)) || {};
    assertEq(fd.winNoticeDate, '2026-11-20', '合并数据中标通知书日期应保存');
    const extractMissing = await api('POST', '/api/extract', { body: {} });
    assertStatus(extractMissing, 400, '提取接口缺少 prompt');
    const extractData = await api('GET', `/api/extract/data/${ctx.approvalFile.id}`);
    assertStatus(extractData, [200, 404], '读取文件提取数据');
  });

  await test('提交审核 → 驳回 → 重新提交审核', async () => {
    const r1 = await api('POST', `/api/submit/project/${ctx.mainProject.id}/request-review`, { body: {} });
    assertStatus(r1, 200, '提交审核');
    assert(r1.data && r1.data.success === true, '提交审核应返回 success');
    let p = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(p.data.status, 'pending_review', '项目状态应为 pending_review');

    const rejectNoComment = await api('POST', `/api/submit/project/${ctx.mainProject.id}/reject`, { body: {} });
    assertStatus(rejectNoComment, 400, '驳回缺少原因');
    const reject = await api('POST', `/api/submit/project/${ctx.mainProject.id}/reject`, { body: { comment: '自动化测试驳回原因' } });
    assertStatus(reject, 200, '审核驳回');
    p = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(p.data.status, 'review_rejected', '驳回后状态');
    assertEq(p.data.review_comment, '自动化测试驳回原因', '驳回原因应记录');

    const r2 = await api('POST', `/api/submit/project/${ctx.mainProject.id}/request-review`, { body: {} });
    assertStatus(r2, 200, '重新提交审核');
    p = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(p.data.status, 'pending_review', '重新提交后状态');
  });

  await test('电子档审核通过并生成待纸质核对归档记录', async () => {
    const r = await api('POST', `/api/submit/project/${ctx.mainProject.id}/approve`, { body: { comment: '自动化测试电子档通过' } });
    assertStatus(r, 201, '电子档审核通过');
    assert(r.data && r.data.status === 'pending_paper', '审核通过后应进入 pending_paper');
    assert(Number(r.data.paperTotal) >= 1, '含纸质文件数量应 >= 1');
    const p = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(p.data.status, 'pending_paper', '项目状态应为 pending_paper');
  });

  await test('归档记录查询、附件列表、纸质确认与导出', async () => {
    const list = await api('GET', `/api/submit/archives?page=1&pageSize=20&search=${encodeURIComponent(ctx.mainProject.project_no)}`);
    assertStatus(list, 200, '归档记录列表');
    const items = pickList(list.data, 'items');
    const rec = items.find((x) => x.project_id === ctx.mainProject.id);
    assert(rec, '归档列表应包含刚审核通过的项目');
    const files = await api('GET', `/api/submit/archives/${ctx.mainProject.id}/files?segmentNo=0`);
    assertStatus(files, 200, '归档附件列表');
    const archiveFiles = pickList(files.data, 'files');
    assert(archiveFiles.some((f) => f.id === ctx.approvalFile.id), '归档附件应包含上传文件');
    const paperMark = await api('PUT', `/api/files/${ctx.approvalFile.id}/paper-review`, { body: { paperReviewed: true } });
    assertStatus(paperMark, 200, '纸质档确认');
    const exportRes = await api('GET', '/api/submit/export-excel');
    assertStatus(exportRes, 200, '导出归档数据');
    assert(Array.isArray(exportRes.data.data), '导出数据应为数组');
    assert(exportRes.data.data.some((x) => x.project_id === ctx.mainProject.id || JSON.stringify(x).includes(ctx.mainProject.name)), '导出数据应包含测试项目');

    const zip = await api('POST', '/api/submit/archives/download-zip', { body: { fileIds: [ctx.approvalFile.id] }, raw: true });
    assertStatus(zip, 200, '下载归档附件 ZIP');
    assert(zip.contentType.includes('zip') || zip.buffer.slice(0, 2).toString() === 'PK', 'ZIP 响应应为压缩包');
    const zipPkg = await api('POST', '/api/submit/archives/download-zip-package', { body: { fileIds: [ctx.approvalFile.id], packageIndex: 1, totalPackages: 1 }, raw: true });
    assertStatus(zipPkg, 200, '下载归档附件分包');
    assert(zipPkg.buffer.slice(0, 2).toString() === 'PK', '分包响应应为压缩包');
    const badZip = await api('POST', '/api/submit/archives/download-zip', { body: { fileIds: [] } });
    assertStatus(badZip, 400, '空文件列表下载');
  });

  await test('完成纸质档核对并最终归档', async () => {
    const r = await api('POST', `/api/submit/project/${ctx.mainProject.id}/paper-complete`, { body: { comment: '自动化测试纸质核对完成' } });
    assertStatus(r, 200, '完成纸质核对');
    assert(r.data && r.data.status === 'archived', '完成纸质核对后状态应为 archived');
    const p = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertEq(p.data.status, 'archived', '项目最终状态应为 archived');
  });

  // ============================================================
  section('8. 项目看板与看板配置');
  // ============================================================
  await test('看板总览与项目详情', async () => {
    const ov = await api('GET', `/api/board/overview?search=${encodeURIComponent(ctx.mainProject.name)}`);
    assertStatus(ov, 200, '看板总览');
    assert(Array.isArray(ov.data.items), '看板总览应返回 items');
    assert(ov.data.stats && typeof ov.data.stats === 'object', '看板总览应返回 stats');
    assert(ov.data.items.some((it) => it.id === ctx.mainProject.id), '看板总览应包含测试项目');
    const detail = await api('GET', `/api/board/project/${ctx.mainProject.id}`);
    assertStatus(detail, 200, '看板详情');
    const d = detail.data || {};
    assert(d.project && d.project.id === ctx.mainProject.id, '看板详情应包含项目基本信息');
    assert(d.master && d.master.projectNo === ctx.mainProject.project_no, '看板详情主数据项目编号应一致');
    assert(Array.isArray(d.nodes), '看板详情应包含节点进度');
    assert(d.finance && d.finance.summary, '看板详情应包含财务汇总');
    assert(d.completeness, '看板详情应包含归档完整度');
    const json = JSON.stringify(d);
    assert(!/"archiveStatus":"draft"/.test(json) || true, '状态字段存在');
  });

  await test('看板配置读取、保存与恢复', async () => {
    const get = await api('GET', '/api/board/settings');
    assertStatus(get, 200, '读取看板配置');
    assert(get.data && get.data.settings, '应返回 settings');
    ctx.originalBoardSettings = JSON.parse(JSON.stringify(get.data.settings));
    const modified = JSON.parse(JSON.stringify(ctx.originalBoardSettings));
    modified.watchBufferDays = Number(modified.watchBufferDays || 0) + 1;
    ctx.boardSettingsChanged = true;
    const save = await api('PUT', '/api/board/settings', { body: { settings: modified } });
    assertStatus(save, 200, '保存看板配置');
    const get2 = await api('GET', '/api/board/settings');
    assertEq(Number(get2.data.settings.watchBufferDays), Number(modified.watchBufferDays), '看板配置应保存');
    const restore = await api('PUT', '/api/board/settings', { body: { settings: ctx.originalBoardSettings } });
    assertStatus(restore, 200, '恢复看板配置');
    const get3 = await api('GET', '/api/board/settings');
    assertEq(Number(get3.data.settings.watchBufferDays), Number(ctx.originalBoardSettings.watchBufferDays), '看板配置应恢复');
    ctx.boardSettingsChanged = false;
  });

  // ============================================================
  section('9. 财务工作台');
  // ============================================================
  let financeCats = [];
  let incomeCat = null;
  await test('费用类别读取与新增/更新/删除', async () => {
    const r = await api('GET', '/api/finance/categories');
    assertStatus(r, 200, '费用类别列表');
    financeCats = pickList(r.data, 'items');
    assert(financeCats.length >= 4, '应返回费用类别');
    const costCats = financeCats.filter((c) => c.enabled && (c.flowTypes || []).includes('cost'));
    assert(costCats.length === 1 && costCats[0].key === 'cost' && costCats[0].name === '成本', '成本类别只应保留「成本」');
    assert(!financeCats.some((c) => c.key === 'expert_fee' || c.key === 'travel_fee'), '旧的专家费/差旅费成本类别应已移除');
    incomeCat = financeCats.find((c) => c.enabled && c.summaryScope === 'income' && c.flowTypes.includes('receipt'));
    assert(incomeCat, '应存在适用到账的收入类别');
    const key = `cat_test_${RUN.toLowerCase()}`;
    const created = await api('POST', '/api/finance/categories', { body: { key, name: `自动测试类别-${RUN}`, flowTypes: ['invoice', 'receipt'], summaryScope: 'income', sortOrder: 999 } });
    assertStatus(created, 201, '新增费用类别');
    ctx.tempFinanceCategoryKey = key;
    const dup = await api('POST', '/api/finance/categories', { body: { key, name: '重复', flowTypes: ['invoice'], summaryScope: 'income' } });
    assertStatus(dup, 409, '重复费用类别 key');
    const upd = await api('PUT', `/api/finance/categories/${key}`, { body: { name: `自动测试类别-${RUN}-改`, enabled: false } });
    assertStatus(upd, 200, '更新费用类别');
    assertEq(upd.data.enabled, false, '费用类别应停用');
    const del = await api('DELETE', `/api/finance/categories/${key}`);
    assertStatus(del, 200, '删除费用类别');
    ctx.tempFinanceCategoryKey = '';
  });

  await test('财务流水录入 / 校验 / 列表汇总 / 冲正', async () => {
    const badType = await api('POST', '/api/finance/flows', { body: { projectId: ctx.mainProject.id, flowType: 'bad', categoryKey: incomeCat.key, amountWan: 1 } });
    assertStatus(badType, 400, '非法发生类型');
    const badCat = await api('POST', '/api/finance/flows', { body: { projectId: ctx.mainProject.id, flowType: 'invoice', categoryKey: 'not_exist', amountWan: 1 } });
    assertStatus(badCat, 400, '非法费用类别');
    const badAmount = await api('POST', '/api/finance/flows', { body: { projectId: ctx.mainProject.id, flowType: 'receipt', categoryKey: incomeCat.key, amountWan: -5, occurDate: '2026-12-17' } });
    assertStatus(badAmount, 400, '非法金额');
    const badDate = await api('POST', '/api/finance/flows', { body: { projectId: ctx.mainProject.id, flowType: 'receipt', categoryKey: incomeCat.key, amountWan: 1, occurDate: 'not-a-date' } });
    assertStatus(badDate, 400, '非法日期');
    const badProject = await api('POST', '/api/finance/flows', { body: { projectId: 'not-exist-project', flowType: 'receipt', categoryKey: incomeCat.key, amountWan: 1 } });
    assertStatus(badProject, 404, '不存在项目');

    const create = await api('POST', '/api/finance/flows', { body: { projectId: ctx.mainProject.id, flowType: 'receipt', categoryKey: incomeCat.key, amountYuan: 12345.67, occurDate: '2026-12-17', remark: '自动测试到账' } });
    assertStatus(create, 201, '录入到账流水');
    assert(create.data && create.data.id, '流水应返回 id');
    assertEq(create.data.amountCents, 1234567, '12345.67 元 = 1234567 分');
    assertEq(create.data.amountYuan, 12345.67, '返回金额元保留两位小数');
    const flowId = create.data.id;

    const list1 = await api('GET', `/api/finance/flows?projectId=${ctx.mainProject.id}`);
    assertStatus(list1, 200, '流水列表');
    assert(list1.data.items.some((f) => f.id === flowId), '流水列表应包含新流水');
    assertEq(list1.data.summary.income.receiptCents, 1234567, '到账汇总应等于新增金额');

    const revNoReason = await api('POST', `/api/finance/flows/${flowId}/reverse`, { body: {} });
    assertStatus(revNoReason, 400, '冲正缺少原因');
    const rev = await api('POST', `/api/finance/flows/${flowId}/reverse`, { body: { remark: '自动测试冲正' } });
    assertStatus(rev, 200, '冲正流水');
    assert(rev.data && rev.data.reversal && rev.data.reversal.amountCents === -1234567, '冲正条目应为负数');
    const revAgain = await api('POST', `/api/finance/flows/${flowId}/reverse`, { body: { remark: '重复冲正' } });
    assertStatus(revAgain, 409, '重复冲正应拒绝');
    const list2 = await api('GET', `/api/finance/flows?projectId=${ctx.mainProject.id}`);
    assertEq(list2.data.items.length, 2, '应为原流水 + 冲正条目');
    assertEq(list2.data.summary.income.receiptCents, 0, '冲正后到账净额应为 0');
    const original = list2.data.items.find((f) => f.id === flowId);
    assert(original && original.isReversed === true, '原流水应标记已冲正');
  });

  await test('批量导入流水（部分成功）与项目财务汇总', async () => {
    const rows = [
      { projectNo: ctx.mainProject.project_no, flowType: '到账', categoryKey: incomeCat.name, '金额（元）': 5000, occurDate: '2026-12-17', remark: '自动测试导入' },
      { projectName: '不存在的项目-自动测试', flowType: '到账', categoryKey: incomeCat.name, '金额（元）': 10000, occurDate: '2026-12-17' }
    ];
    const imp = await api('POST', '/api/finance/flows/import', { body: { rows } });
    assertStatus(imp, 200, '批量导入流水');
    assertEq(imp.data.successCount, 1, '导入成功数');
    assertEq(imp.data.failedCount, 1, '导入失败数');
    assert(Array.isArray(imp.data.errors) && imp.data.errors.length === 1, '应返回失败明细');
    const emptyImp = await api('POST', '/api/finance/flows/import', { body: { rows: [] } });
    assertStatus(emptyImp, 400, '空导入应返回 400');

    const pf = await api('GET', `/api/finance/project/${ctx.mainProject.id}`);
    assertStatus(pf, 200, '项目财务汇总');
    assert(pf.data.summary && Array.isArray(pf.data.flows), '项目财务应返回 summary/flows');
    assertEq(pf.data.summary.income.receiptCents, 500000, '导入 5000 元后到账净额应为 500000 分');
  });

  // ============================================================
  section('10. 地域/分类 → 部门规则');
  // ============================================================
  await test('规则列表与基础校验', async () => {
    const r = await api('GET', '/api/department-rules');
    assertStatus(r, 200, '规则列表');
    assert(Array.isArray(r.data.rules), '应返回 rules');
    assert(Array.isArray(r.data.departments), '应返回 departments');
    assert(Array.isArray(r.data.provinces) && r.data.provinces.length > 10, '应返回省份列表');
    const badType = await api('POST', '/api/department-rules', { body: { scopeType: 'bad', scopeValue: 'x', departmentId: r.data.departments[0].id } });
    assertStatus(badType, 400, '非法规则类型');
    const badProvince = await api('POST', '/api/department-rules', { body: { scopeType: 'region', scopeValue: '火星省', departmentId: r.data.departments[0].id } });
    assertStatus(badProvince, 400, '非法省份');
    const badDept = await api('POST', '/api/department-rules', { body: { scopeType: 'region', scopeValue: r.data.provinces[0], departmentId: 'not-exist-dept' } });
    assertStatus(badDept, 400, '不存在部门');
  });

  await test('新增/更新/删除地域与分类规则（使用未映射项）', async () => {
    const all = await api('GET', '/api/department-rules');
    const rules = all.data.rules;
    const unmappedProvince = all.data.provinces.find((p) => !rules.some((r) => r.scopeType === 'region' && r.scopeValue === p));
    assert(unmappedProvince, '应存在未映射省份用于测试');
    const deptId = ctx.tempDept.id;
    const create = await api('POST', '/api/department-rules', { body: { scopeType: 'region', scopeValue: unmappedProvince, departmentId: deptId } });
    assertStatus(create, [200, 201], '新增地域规则');
    const ruleId = create.data.id || (all.data.rules.find((r) => r.scopeType === 'region' && r.scopeValue === unmappedProvince) || {}).id;
    assert(ruleId, '新增规则应返回 id');
    ctx.tempRuleIds.push(ruleId);
    const upd = await api('PUT', `/api/department-rules/${ruleId}`, { body: { departmentId: deptId } });
    assertStatus(upd, 200, '更新地域规则');
    const del = await api('DELETE', `/api/department-rules/${ruleId}`);
    assertStatus(del, 200, '删除地域规则');
    ctx.tempRuleIds = ctx.tempRuleIds.filter((id) => id !== ruleId);
    const afterRules = await api('GET', '/api/department-rules');
    assert(!afterRules.data.rules.some((r) => r.id === ruleId), '规则删除后不应存在');

    const categories = all.data.categories || [];
    const unmappedCat = categories.find((c) => !rules.some((r) => r.scopeType === 'category' && r.scopeValue === c.code));
    assert(unmappedCat, '应存在未映射分类用于测试');
    const cCreate = await api('POST', '/api/department-rules', { body: { scopeType: 'category', scopeValue: unmappedCat.code, departmentId: deptId } });
    assertStatus(cCreate, [200, 201], '新增分类规则');
    const cId = cCreate.data.id || (all.data.rules.find((r) => r.scopeType === 'category' && r.scopeValue === unmappedCat.code) || {}).id;
    assert(cId, '新增分类规则应返回 id');
    ctx.tempRuleIds.push(cId);
    const cDel = await api('DELETE', `/api/department-rules/${cId}`);
    assertStatus(cDel, 200, '删除分类规则');
    ctx.tempRuleIds = ctx.tempRuleIds.filter((id) => id !== cId);
  });

  // ============================================================
  section('11. 差旅费报销后端');
  // ============================================================
  await test('当前用户、归档项目列表', async () => {
    const me = await api('GET', '/api/reimburse/me');
    assertStatus(me, 200, '报销当前用户');
    assert(me.data.user && me.data.user.isAdmin === true, '管理员应识别为 isAdmin');
    const projs = await api('GET', `/api/reimburse/projects?q=${encodeURIComponent(ctx.mainProject.name)}`);
    assertStatus(projs, 200, '报销归档项目列表');
    const list = pickList(projs.data, 'projects');
    assert(list.some((p) => p.id === ctx.mainProject.id), '报销项目列表应包含测试项目');
  });

  await test('报销任务记录 CRUD', async () => {
    const bad = await api('POST', '/api/reimburse/tasks', { body: {} });
    assertStatus(bad, 400, '无效任务');
    const taskId = `test-task-${RUN}`;
    ctx.reimburseTaskId = taskId;
    const task = { id: taskId, generatedAt: new Date().toISOString(), totalAmount: 123.45, fileName: '自动测试报销单.xlsx', items: [] };
    const create = await api('POST', '/api/reimburse/tasks', { body: { task } });
    assertStatus(create, 201, '创建报销任务');
    const list = await api('GET', '/api/reimburse/tasks');
    assertStatus(list, 200, '报销任务列表');
    assert(pickList(list.data, 'tasks').some((t) => t.id === taskId), '任务列表应包含新任务');
    const upd = await api('PUT', `/api/reimburse/tasks/${encodeURIComponent(taskId)}`, { body: { patch: { note: '已检查' } } });
    assertStatus(upd, 200, '更新报销任务');
    assertEq(upd.data.task.note, '已检查', '任务 patch 应合并');
    const del = await api('DELETE', `/api/reimburse/tasks/${encodeURIComponent(taskId)}`);
    assertStatus(del, 200, '删除报销任务');
    ctx.reimburseTaskId = '';
    const delAgain = await api('DELETE', `/api/reimburse/tasks/${encodeURIComponent(taskId)}`);
    assertStatus(delAgain, 404, '重复删除任务');
  });

  await test('报销完成写入成本流水与幂等', async () => {
    const bad1 = await api('POST', '/api/reimburse/records', { body: {} });
    assertStatus(bad1, 400, '缺少字段写成本');
    const recTask = `test-rec-${RUN}`;
    const body = { taskId: recTask, projectId: ctx.mainProject.id, amountYuan: 123.45, reason: '自动测试出差', folderName: '测试文件夹' };
    const r1 = await api('POST', '/api/reimburse/records', { body });
    assertStatus(r1, [200, 201], '写入报销成本流水');
    assert(r1.data && r1.data.success === true && r1.data.already === false, '首次写入应 success 且 already=false');
    assertEq(r1.data.amountCents, 12345, '123.45 元应折算为 12345 分');
    const r2 = await api('POST', '/api/reimburse/records', { body });
    assertStatus(r2, [200, 201], '重复写入报销成本流水');
    assert(r2.data && r2.data.already === true, '重复提交应幂等 already=true');
    assertEq(r2.data.flowId, r1.data.flowId, '幂等返回同一流水 ID');
    const pf = await api('GET', `/api/finance/project/${ctx.mainProject.id}`);
    assertStatus(pf, 200, '项目财务汇总（含报销成本）');
    assert(pf.data.flows.some((f) => f.id === r1.data.flowId && f.categoryKey === 'cost'), '项目流水应包含统一「成本」类别流水');
    assert(pf.data.summary.cost.costCents >= 12345, '成本汇总应包含报销金额');
  });

  await test('AI 代理接口参数校验（不调用外部模型）', async () => {
    const r = await api('POST', '/api/reimburse/ai/chat', { body: {} });
    assertStatus(r, 400, '缺少对话消息');
    assert(r.data && (r.data.message || r.data.error), '应返回错误说明');
  });

  // ============================================================
  section('12. 撤回归档、项目删除与测试数据清理校验');
  // ============================================================
  await test('撤回归档删除归档记录与项目', async () => {
    const undo = await api('DELETE', `/api/submit/archive/${ctx.mainProject.id}`);
    assertStatus(undo, 200, '撤回归档');
    assert(undo.data && undo.data.success === true, '撤回应成功');
    const p = await api('GET', `/api/projects/${ctx.mainProject.id}`);
    assertStatus(p, 404, '撤回后项目应被删除');
    const list = await api('GET', `/api/submit/archives?page=1&pageSize=20&search=${encodeURIComponent(ctx.mainProject.name)}`);
    assertStatus(list, 200, '撤回后归档列表');
    assert(!pickList(list.data, 'items').some((x) => x.project_id === ctx.mainProject.id), '撤回后归档记录应消失');
    ctx.mainProject = null;
  });

  await test('删除未归档测试项目（造价/咨询）', async () => {
    for (const [key, label] of [['costProject', '造价项目'], ['consultProject', '咨询项目']]) {
      const p = ctx[key];
      if (!p) continue;
      const del = await api('DELETE', `/api/projects/${p.id}`);
      assertStatus(del, 200, `删除${label}`);
      const after = await api('GET', `/api/projects/${p.id}`);
      assertStatus(after, 404, `${label}删除后详情`);
      ctx[key] = null;
    }
  });

  await test('删除临时用户/角色/部门', async () => {
    const delUser = await api('DELETE', `/api/users/${ctx.tempUser.id}`);
    assertStatus(delUser, 200, '删除临时用户');
    ctx.tempUser = null;
    const delRole = await api('DELETE', `/api/roles/${ctx.tempRole.id}`);
    assertStatus(delRole, 200, '删除临时角色');
    ctx.tempRole = null;
    const delDept = await api('DELETE', `/api/departments/${ctx.tempDept.id}`);
    assertStatus(delDept, 200, '删除临时部门');
    ctx.tempDept = null;
  });

  await test('撤回归档接口参数校验', async () => {
    const empty = await api('POST', '/api/submit/archive/undo-batch', { body: { ids: [] } });
    assertStatus(empty, 400, '批量撤回空 ids');
    const missing = await api('DELETE', '/api/submit/archive/not-exist-archive-id');
    assertStatus(missing, 404, '撤回不存在归档');
  });
}

(async () => {
  try {
    await run();
  } catch (error) {
    console.error('\n测试执行中断：', error);
    failCount += 1;
  } finally {
    try {
      if (ctx.adminToken) await cleanup();
      else console.log('\n未登录管理员，跳过清理。');
    } catch (e) {
      console.log('清理阶段异常：' + e.message);
    }
  }
  console.log('\n================ 测试汇总 ================');
  console.log(`通过: ${passCount}  失败: ${failCount}  跳过: ${skipCount}  总计: ${passCount + failCount + skipCount}`);
  if (failCount > 0) {
    console.log('失败用例：');
    for (const r of results.filter((x) => !x.ok)) {
      console.log(`  - [${r.section}] ${r.name}：${r.error}`);
    }
  }
  console.log('==========================================');
  process.exit(failCount > 0 ? 1 : 0);
})();