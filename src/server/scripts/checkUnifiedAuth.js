/**
 * 统一登录配置自检脚本
 * 用法：
 *   node scripts/checkUnifiedAuth.js
 *   可选：UNIFIED_TEST_USER=xxx UNIFIED_TEST_PASSWORD=xxx node scripts/checkUnifiedAuth.js
 *
 * 作用：检查 UNIFIED_AUTH_BASE_URL / UNIFIED_APP_ID 是否正确、接口是否可达、返回格式是否正常。
 * 不会打印密码或 token。
 */
const fetch = require('node-fetch');
const config = require('../config');

async function main() {
  const baseUrl = String(config.unifiedAuth.baseUrl || '').trim().replace(/\/+$/, '');
  const appId = config.unifiedAuth.appId;
  console.log('UNIFIED_AUTH_BASE_URL =', baseUrl || '(未配置)');
  console.log('UNIFIED_APP_ID       =', appId);
  if (!baseUrl) {
    console.error('\n[未配置] 请在 src/server/.env 中设置 UNIFIED_AUTH_BASE_URL（测试 http://192.168.3.54:8670，正式 http://192.168.3.55:8670），然后重启后端服务。');
    process.exitCode = 1;
    return;
  }
  if (/\/system(\/|$)/i.test(baseUrl)) {
    console.warn('\n[注意] UNIFIED_AUTH_BASE_URL 不应包含 /system 后缀，正确值示例：http://192.168.3.54:8670');
  }

  try {
    const res = await fetch(baseUrl + '/system/user/getInfo', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', 'X-App-Id': appId },
      timeout: 8000
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    console.log('\n探测 GET /system/user/getInfo（不带 token）');
    console.log('HTTP 状态:', res.status, '| Server:', res.headers.get('server') || '(无)');
    if (!data) {
      console.error('返回不是 JSON，说明地址/路径不对（正确地址应为 http://IP:8670，不要带 /system 后缀）。返回片段:', text.slice(0, 120));
      process.exitCode = 1;
      return;
    }
    console.log('返回 JSON:', JSON.stringify(data).slice(0, 200));
    if (data.code === -401 || /token|验证/i.test(String(data.msg || ''))) {
      console.log('\n[正常] 统一登录接口可达且能识别应用。若登录仍提示「账号密码错误」，请确认使用的是公司统一用户系统的账号密码（不是原档案系统本地密码）。');
    } else if (/应用/.test(String(data.msg || ''))) {
      console.error('\n[异常] 应用标识未被识别，请检查 UNIFIED_APP_ID 是否为统一系统登记的 dangan。');
      process.exitCode = 1;
    } else {
      console.warn('\n[需确认] 接口可达，但返回内容与预期不完全一致，请核对 UNIFIED_AUTH_BASE_URL 是否为统一登录服务地址。');
    }
  } catch (e) {
    console.error('\n[失败] 无法连接统一登录服务:', e.message);
    console.error('请检查服务器到统一登录服务的网络、端口 8670、以及 UNIFIED_AUTH_BASE_URL 配置。');
    process.exitCode = 1;
    return;
  }

  const user = process.env.UNIFIED_TEST_USER;
  const password = process.env.UNIFIED_TEST_PASSWORD;
  if (user && password) {
    try {
      const res = await fetch(baseUrl + '/system/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-App-Id': appId },
        body: JSON.stringify({ username: user, password }),
        timeout: 8000
      });
      const data = await res.json().catch(() => null);
      if (data && data.code === 0 && data.data && data.data.token) {
        console.log(`\n[登录测试] 账号 ${user} 登录统一系统成功（已获取 token，未打印）。`);
      } else {
        console.log(`\n[登录测试] 账号 ${user} 登录失败: code=${data ? data.code : '?'} msg=${data ? data.msg : '(非 JSON 响应)'}`);
        console.log('如确认密码无误，请联系统一系统管理员核对该账号状态/密码。');
      }
    } catch (e) {
      console.error('\n[登录测试] 请求失败:', e.message);
    }
  }
}

main();
