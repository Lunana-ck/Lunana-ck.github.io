import fs from 'node:fs';
import path from 'node:path';

/** 从项目根目录 .env 读取环境变量（不覆盖已有系统环境变量） */
export function loadEnv(root) {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

/** 创建一个 DeepSeek 调用器；未配置 Key 时 chat() 返回 null，调用方走兜底逻辑 */
export function createDeepSeek(root) {
  loadEnv(root);
  const apiKey = process.env.DEEPSEEK_API_KEY || '';
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');

  async function chat(messages, { temperature = 0.3, maxTokens = 900, json = false } = {}) {
    if (!apiKey) return null;
    try {
      const body = { model, messages, temperature, max_tokens: maxTokens, stream: false };
      if (json) body.response_format = { type: 'json_object' };
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });
      if (!response.ok) {
        console.warn(`[deepseek] 请求失败 ${response.status}`);
        return null;
      }
      const data = await response.json();
      return data.choices?.[0]?.message?.content?.trim() || null;
    } catch (error) {
      console.warn(`[deepseek] 调用异常：${error.message}`);
      return null;
    }
  }

  return { enabled: Boolean(apiKey), model, chat };
}

/** 宽松解析模型返回的 JSON（兼容 ```json 包裹） */
export function parseJsonLoose(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}
