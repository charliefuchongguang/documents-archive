/**
 * 阿里云百炼（DashScope OpenAI 兼容模式）模型调用封装
 * - 通用文本/多模态 Chat API 调用
 * - 文本默认模型 deepseek-v4.1-flash-1214，图片理解/扫描件识别默认 qwen4-max（可在 .env 配置）
 * - 连接测试
 */
const fetch = require('node-fetch');
const config = require('../config');

const DEFAULT_TIMEOUT = 120000;

/**
 * 拼接百炼 OpenAI 兼容 chat/completions 地址
 * 兼容 baseUrl 配置为：
 * - https://dashscope.aliyuncs.com/compatible-mode/v1
 * - https://dashscope.aliyuncs.com/compatible-mode
 * - https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions
 * @param {string} baseUrl
 * @returns {string}
 */
function buildChatCompletionsUrl(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v1$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

/**
 * 判断消息中是否包含图片内容（用于自动切换视觉模型）
 * @param {Array} messages
 * @returns {boolean}
 */
function hasImageContent(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some((msg) => {
    if (!msg || !Array.isArray(msg.content)) return false;
    return msg.content.some((part) => {
      if (!part || typeof part !== 'object') return false;
      if (part.type === 'image_url' || part.type === 'input_image' || part.type === 'image') return true;
      return !!part.image_url;
    });
  });
}

/**
 * 提取模型返回文本（兼容 content 为字符串或分段数组）
 * @param {Object} data
 * @returns {string}
 */
function extractMessageContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : (part?.text || part?.content || '')))
      .join('')
      .trim();
  }
  return '';
}

/**
 * 容错解析模型返回的 JSON（兼容 ```json 代码块、前后说明文字）
 * @param {string} content
 * @returns {Object}
 */
function parseJsonContent(content) {
  try {
    return JSON.parse(content);
  } catch { /* 继续尝试提取 */ }

  const codeBlock = String(content).match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (codeBlock) {
    try {
      return JSON.parse(codeBlock[1]);
    } catch { /* 继续尝试提取 */ }
  }

  const first = content.indexOf('{');
  const last = content.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(content.slice(first, last + 1));
    } catch { /* 解析失败 */ }
  }

  throw new Error('阿里百炼返回的内容不是有效的 JSON');
}

class BailianService {
  /**
   * 调用百炼 Chat Completions
   * @param {Array} messages - OpenAI 兼容消息数组（支持文本与 image_url 多模态）
   * @param {Object} options - { model, vision, jsonMode, maxTokens, temperature, timeout }
   * @returns {Promise<Object|string>}
   */
  async chatMessages(messages, options = {}) {
    const apiKey = config.bailian.apiKey;
    if (!apiKey) {
      const err = new Error('未配置阿里百炼 API Key（请在 .env 设置 BAILIAN_API_KEY 或 DASHSCOPE_API_KEY）');
      err.status = 400;
      throw err;
    }

    const isVision = options.vision === true || hasImageContent(messages);
    const requestedModel = String(options.model || '').trim();
    const useRequested = requestedModel && !/^deepseek-(chat|reasoner)$/i.test(requestedModel);
    const model = useRequested
      ? requestedModel
      : (isVision ? config.bailian.visionModel : config.bailian.model);
    const jsonMode = options.jsonMode === true && !isVision;
    const temperature = options.temperature !== undefined ? options.temperature : 0.3;
    const timeout = Number(options.timeout) || DEFAULT_TIMEOUT;

    const baseBody = {
      model,
      messages,
      temperature
    };
    if (options.maxTokens) baseBody.max_tokens = Number(options.maxTokens);

    const send = async (withJsonMode) => {
      const body = { ...baseBody };
      if (withJsonMode) body.response_format = { type: 'json_object' };
      return fetch(buildChatCompletionsUrl(config.bailian.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(body),
        timeout
      });
    };

    let response = await send(jsonMode);

    if (jsonMode && response.status === 400) {
      const errorText = await response.text();
      // 某些模型不支持 response_format=json_object 时，去掉该参数重试一次
      if (/response_format|json_object|json mode|not support|不支持/i.test(errorText)) {
        response = await send(false);
      } else {
        const err = new Error(`阿里百炼 API 请求失败 (${response.status}): ${errorText}`);
        err.status = 502;
        err.upstreamStatus = response.status;
        throw err;
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      // 注意：不把上游 401 直接透传为 HTTP 401，避免前端误判登录过期
      const err = new Error(`阿里百炼 API 请求失败 (${response.status}): ${errorText}`);
      err.status = 502;
      err.upstreamStatus = response.status;
      throw err;
    }

    const data = await response.json();
    const content = extractMessageContent(data);
    if (!content) {
      throw new Error('阿里百炼 API 返回内容为空');
    }

    if (options.jsonMode === true && !isVision) {
      return parseJsonContent(content);
    }
    return content;
  }

  /**
   * 调用百炼模型（单条提示词入口，兼容原有提取/分类/合同提取调用）
   * @param {string} prompt - 提示词
   * @param {Object} options - { model, jsonMode, maxTokens, temperature }
   * @returns {Promise<Object|string>}
   */
  async callModel(prompt, options = {}) {
    const { jsonMode = true, ...rest } = options || {};
    return this.chatMessages([{ role: 'user', content: prompt }], { ...rest, jsonMode });
  }

  /**
   * 测试 API 连接
   */
  async testConnection() {
    try {
      await this.callModel('请回复"连接成功"', { jsonMode: false });
      return { success: true, message: '连接成功' };
    } catch (error) {
      return { success: false, message: error.message };
    }
  }
}

module.exports = new BailianService();
module.exports.buildChatCompletionsUrl = buildChatCompletionsUrl;
module.exports.parseJsonContent = parseJsonContent;