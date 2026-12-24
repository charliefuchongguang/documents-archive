/**
 * 配置模块 - 读取 .env 环境变量，导出结构化配置对象
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const SERVER_ROOT = path.resolve(__dirname, '..');

/**
 * 将相对 server/ 的路径解析为绝对路径（去掉前导 /，避免落到系统根）
 * @param {string} rel
 * @param {string} fallback
 * @returns {string}
 */
function resolveServerPath(rel, fallback) {
  const raw = String(rel || fallback).trim() || fallback;
  return path.resolve(SERVER_ROOT, raw.replace(/^[/\\]+/, ''));
}

/**
 * 解析 MinerU 异步 API 根地址。
 * 兼容旧 env：MINERU_PARSE_URL 若以 /tasks 结尾则去掉后缀作为 baseUrl。
 * @returns {string}
 */
function resolveMineruBaseUrl() {
  const fromBase = (process.env.MINERU_BASE_URL || '').trim().replace(/\/+$/, '');
  if (fromBase) return fromBase;

  const parseUrl = (process.env.MINERU_PARSE_URL || '').trim().replace(/\/+$/, '');
  if (parseUrl) {
    if (/\/tasks$/i.test(parseUrl)) {
      return parseUrl.replace(/\/tasks$/i, '');
    }
    // 旧 file_parse 地址不再使用，回退默认异步基址
    if (/\/file_parse$/i.test(parseUrl)) {
      return 'http://192.168.3.6:8002';
    }
    return parseUrl;
  }
  return 'http://192.168.3.6:8002';
}

const mineruBaseUrl = resolveMineruBaseUrl();

// MinerU 4.x（V1 Router，/v1/tasks 协议）与 3.x（/tasks 协议）两套服务均可调用
// 默认走 4.x；MINERU_API_VERSION=3 可回退旧协议
const mineruApiVersion = String(process.env.MINERU_API_VERSION || '4').trim() === '3' ? '3' : '4';
const mineruV4BaseUrl = String(process.env.MINERU_V4_BASE_URL || 'http://192.168.3.6:8100').trim().replace(/\/+$/, '');

module.exports = {
  // 服务配置
  port: process.env.PORT || 3000,
  jwtSecret: process.env.JWT_SECRET || 'default-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '3h',

  // 统一用户接口（bjzcc-api，公司统一账号体系）
  // 测试环境 192.168.3.54:8670 / 正式环境 192.168.3.55:8670，部署时用环境变量覆盖
  unifiedAuth: {
    // 必须在 .env 显式配置（测试 192.168.3.54:8670 / 正式 192.168.3.55:8670），不设默认值，避免静默连到错误环境
    baseUrl: String(process.env.UNIFIED_AUTH_BASE_URL || '').trim().replace(/\/+$/, ''),
    appId: String(process.env.UNIFIED_APP_ID || 'dangan').trim() || 'dangan',
    // 财务角色白名单（统一用户名，逗号分隔）：统一系统只区分管理员/普通用户，
    // 财务工作台与财务工具箱依赖本系统 finance 角色，由该白名单授予
    financeUsers: String(process.env.UNIFIED_FINANCE_USERS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    // 部门负责人白名单（统一用户名，逗号分隔）：名单内用户登录后获得 dept_manager 角色（本部门项目可见 + 可修改项目主数据）
    // 留空时：保留本地已有 dept_manager 角色，或按统一系统返回的角色名「部门负责人」识别
    deptManagerUsers: String(process.env.UNIFIED_DEPT_MANAGER_USERS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  },

  // 阿里云百炼（DashScope OpenAI 兼容模式）
  bailian: {
    apiKey: String(process.env.BAILIAN_API_KEY || process.env.DASHSCOPE_API_KEY || '').trim(),
    baseUrl: String(
      process.env.BAILIAN_BASE_URL
      || process.env.DASHSCOPE_BASE_URL
      || 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    ).trim().replace(/\/+$/, ''),
    model: String(process.env.BAILIAN_MODEL || process.env.DASHSCOPE_MODEL || 'deepseek-v4.1-flash-1214').trim(),
    visionModel: String(
      process.env.BAILIAN_VISION_MODEL || process.env.DASHSCOPE_VISION_MODEL || 'qwen4-max'
    ).trim(),
  },

  // MinerU 官方服务（mineru.net 精准解析 API；用于公告/公示等公开信息，缓解内网 MinerU 压力）
  // 支持直接填 API Token（MINERU_OFFICIAL_TOKEN），或填 OpenXLab Access Key ID / Secret Access Key 自动换取 JWT
  mineruOfficial: {
    baseUrl: String(process.env.MINERU_OFFICIAL_BASE_URL || 'https://mineru.net/api/v4').trim().replace(/\/+$/, ''),
    authBaseUrl: String(
      process.env.MINERU_OFFICIAL_AUTH_BASE_URL
      || 'https://openapi.openxlab.org.cn/api/v1/sso-be/api/v1/open/'
    ).trim().replace(/\/+$/, '') + '/',
    token: String(process.env.MINERU_OFFICIAL_TOKEN || '').trim(),
    accessKeyId: String(
      process.env.MINERU_OFFICIAL_ACCESS_KEY_ID || process.env.OPENXLAB_ACCESS_KEY_ID || ''
    ).trim(),
    secretAccessKey: String(
      process.env.MINERU_OFFICIAL_SECRET_ACCESS_KEY || process.env.OPENXLAB_SECRET_ACCESS_KEY || ''
    ).trim(),
    modelVersion: String(process.env.MINERU_OFFICIAL_MODEL_VERSION || 'vlm').trim() || 'vlm',
    language: String(process.env.MINERU_OFFICIAL_LANGUAGE || 'ch').trim() || 'ch',
    isOcr: String(process.env.MINERU_OFFICIAL_IS_OCR || 'true').toLowerCase() !== 'false',
    enableTable: String(process.env.MINERU_OFFICIAL_ENABLE_TABLE || 'true').toLowerCase() !== 'false',
    enableFormula: String(process.env.MINERU_OFFICIAL_ENABLE_FORMULA || 'true').toLowerCase() !== 'false',
  },

  // MineRU 异步任务 API（对齐 hegui mineru：POST/GET /tasks，替换原 file_parse）
  mineru: {
    /** '4' = MinerU V1 Router（4.x，默认）；'3' = 旧版 /tasks 异步接口 */
    apiVersion: mineruApiVersion,
    /** 4.x 服务地址（内网 http://192.168.3.6:8100；外网 https://api.bjzcc.cn:60443/mineru4-api） */
    v4BaseUrl: mineruV4BaseUrl,
    /** 4.x 解析档位：flash / basic / standard（PDF/图片生效；原生文档固定 flash） */
    v4Tier: process.env.MINERU_V4_TIER || 'standard',
    /** 4.x 输出格式（default → 完整 ZIP，含 markdown.md / markdown_zcc.md） */
    v4OutputFormats: ['default'],
    /** 4.x 优先读取 markdown_zcc.md（含页锚点/图片 OCR），否则 markdown.md */
    v4PreferZcc: String(process.env.MINERU_V4_PREFER_ZCC || 'true').toLowerCase() !== 'false',
    baseUrl: mineruBaseUrl,
    /** @deprecated 兼容旧引用：指向 {baseUrl}/tasks */
    parseUrl: process.env.MINERU_PARSE_URL || `${mineruBaseUrl}/tasks`,
    healthUrl: process.env.MINERU_HEALTH_URL || `${mineruBaseUrl}/health`,
    parseTimeoutMs: Number(process.env.MINERU_PARSE_TIMEOUT_MS) || 300000,
    maxConcurrent: Number(process.env.MINERU_MAX_CONCURRENT) || 2,
    pollIntervalMs: Number(process.env.MINERU_POLL_INTERVAL_MS) || 5000,
    taskTimeoutMs: Number(process.env.MINERU_TASK_TIMEOUT_MS) || 1800000,
    forceReparse: String(process.env.MINERU_FORCE_REPARSE || 'false').toLowerCase() === 'true',
    /** 文件处理队列并发（可同时等待多个 MinerU 任务；真正打 API 由 maxConcurrent 限制） */
    fileQueueConcurrency: Number(process.env.MINERU_FILE_QUEUE_CONCURRENCY) || 10,
    parseParams: {
      return_middle_json: 'false',
      return_model_output: 'false',
      return_md: 'true',
      return_images: 'false',
      end_page_id: '99999',
      parse_method: 'auto',
      start_page_id: '0',
      lang_list: 'ch',
      output_dir: process.env.MINERU_OUTPUT_DIR || '/tmp/mineru_docarchive_outputs',
      return_content_list: 'false',
      backend: 'vlm-http-client',
      table_enable: 'true',
      response_format_zip: 'true',
      formula_enable: 'true',
    },
    parseHeaders: {
      Accept: '*/*',
      Connection: 'keep-alive',
    },
  },

  // 本地存储（绝对路径，相对 server/）
  localStorage: {
    basePath: resolveServerPath(process.env.LOCAL_STORAGE_BASE_PATH, 'uploads/archives'),
    tempPath: resolveServerPath(process.env.LOCAL_STORAGE_TEMP_PATH, 'uploads/temp'),
  },
};
