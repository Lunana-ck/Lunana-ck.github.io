#!/usr/bin/env node
/**
 * LUNA AI Studio · 站内问答助手服务（零依赖 Node HTTP 服务）
 *
 * 流程：关键词检索 public/agent-index.json → 拼接站内资料 → 调用 DeepSeek API → 返回答案与来源。
 *
 * 启动：
 *   npm run agent
 * 环境变量（项目根目录 .env 或系统环境变量）：
 *   DEEPSEEK_API_KEY   必填，DeepSeek API Key
 *   DEEPSEEK_MODEL     可选，默认 deepseek-chat
 *   AGENT_PORT         可选，默认 8787
 *   DEEPSEEK_BASE_URL  可选，默认 https://api.deepseek.com
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_PATH = path.join(ROOT, 'public', 'agent-index.json');
const TAG = '[agent]';

/* ---------------- 加载 .env ---------------- */

function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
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

loadEnvFile();

const PORT = Number(process.env.AGENT_PORT || 8787);
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const API_KEY = process.env.DEEPSEEK_API_KEY || '';

/* ---------------- 索引加载 ---------------- */

function loadIndex() {
  if (!fs.existsSync(INDEX_PATH)) {
    console.error(`${TAG} 未找到 public/agent-index.json，请先运行：npm run agent:index`);
    return { docs: [], chunks: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
  } catch (error) {
    console.error(`${TAG} 索引解析失败：${error.message}`);
    return { docs: [], chunks: [] };
  }
}

const index = loadIndex();

/* ---------------- 检索 ---------------- */

function tokenize(text) {
  const lower = String(text || '').toLowerCase();
  const terms = new Set();
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_+#.-]*/g)) {
    if (match[0].length >= 2) terms.add(match[0]);
  }
  const cjk = lower.replace(/[^\u4e00-\u9fff]+/g, ' ');
  for (const seg of cjk.split(/\s+/)) {
    if (!seg) continue;
    if (seg.length === 1) terms.add(seg);
    for (let i = 0; i < seg.length - 1; i++) terms.add(seg.slice(i, i + 2));
  }
  return [...terms];
}

function retrieve(question, topK = 5) {
  const terms = tokenize(question);
  if (!terms.length) return [];
  const scored = [];
  for (const chunk of index.chunks) {
    const title = chunk.title.toLowerCase();
    const text = chunk.text.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (title.includes(term)) score += 3;
      if (text.includes(term)) score += 1;
    }
    if (score > 0) scored.push({ chunk, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked = [];
  const perDoc = new Map();
  for (const { chunk } of scored) {
    const count = perDoc.get(chunk.docId) || 0;
    if (count >= 2) continue;
    perDoc.set(chunk.docId, count + 1);
    picked.push(chunk);
    if (picked.length >= topK) break;
  }
  return picked;
}

/* ---------------- DeepSeek 调用 ---------------- */

function buildMessages(question, history, chunks) {
  const system = [
    '你是「LUNA AI Studio」的站内问答助手，帮助访客了解站内知识库、实战案例、个人作品、迭代日志与分析文章。',
    '请严格遵守：',
    '1. 只依据下方【站内资料】回答，不要编造资料中没有的事实；',
    '2. 引用资料时在句末用 [1] [2] 这样的编号标注来源；',
    '3. 如果资料不足以回答，直接说明站内暂无相关内容，并建议查看相关栏目；',
    '4. 用简洁清晰的中文回答，控制在 300 字以内。',
  ].join('\n');

  const context = chunks.length
    ? chunks
        .map((chunk, i) => `[${i + 1}] 《${chunk.title}》（${chunk.type}）${chunk.url}\n${chunk.text.slice(0, 700)}`)
        .join('\n\n')
    : '（未检索到相关站内资料）';

  const messages = [{ role: 'system', content: system }];
  for (const item of history.slice(-6)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const content = String(item.content || '').slice(0, 1000);
    if (content) messages.push({ role: item.role, content });
  }
  messages.push({ role: 'user', content: `【站内资料】\n${context}\n\n【访客问题】\n${question}` });
  return messages;
}

async function askDeepSeek(question, history, chunks) {
  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages: buildMessages(question, history, chunks),
      temperature: 0.3,
      max_tokens: 800,
      stream: false,
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`DeepSeek API ${response.status}: ${detail.slice(0, 200)}`);
  }
  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || '抱歉，我暂时没有生成有效回答，请稍后再试。';
}

/* ---------------- HTTP 服务 ---------------- */

const hits = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 30;

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((time) => now - time < WINDOW_MS);
  if (list.length >= MAX_REQUESTS) {
    hits.set(ip, list);
    return true;
  }
  list.push(now);
  hits.set(ip, list);
  return false;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

function readBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      model: MODEL,
      hasKey: Boolean(API_KEY),
      docs: index.docs.length,
      chunks: index.chunks.length,
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/chat') {
    const ip = req.socket.remoteAddress || 'unknown';
    if (rateLimited(ip)) {
      sendJson(res, 429, { error: 'rate_limited', message: '提问太频繁了，请稍后再试。' });
      return;
    }

    let payload;
    try {
      payload = JSON.parse((await readBody(req)) || '{}');
    } catch {
      sendJson(res, 400, { error: 'bad_request', message: '请求格式不正确。' });
      return;
    }

    const question = String(payload.question || '').trim();
    if (!question) {
      sendJson(res, 400, { error: 'empty_question', message: '请输入你的问题。' });
      return;
    }
    if (question.length > 500) {
      sendJson(res, 400, { error: 'question_too_long', message: '问题太长了，请精简到 500 字以内。' });
      return;
    }
    if (!API_KEY) {
      sendJson(res, 503, {
        error: 'missing_api_key',
        message: '问答助手尚未配置 DEEPSEEK_API_KEY，请在项目根目录 .env 中填写后重启 npm run agent。',
      });
      return;
    }

    const chunks = retrieve(question);
    const sources = [];
    const seen = new Set();
    for (const chunk of chunks) {
      if (seen.has(chunk.url)) continue;
      seen.add(chunk.url);
      sources.push({ title: chunk.title, url: chunk.url, type: chunk.type });
    }

    try {
      const history = Array.isArray(payload.history) ? payload.history : [];
      const answer = await askDeepSeek(question, history, chunks);
      sendJson(res, 200, { answer, sources });
    } catch (error) {
      console.error(`${TAG} 回答生成失败：${error.message}`);
      sendJson(res, 502, { error: 'upstream_error', message: '问答服务暂时不可用，请稍后再试。' });
    }
    return;
  }

  sendJson(res, 404, { error: 'not_found', message: '接口不存在。' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`${TAG} 服务已启动：http://127.0.0.1:${PORT}`);
  console.log(`${TAG} 模型：${MODEL} · 索引：${index.docs.length} 篇文档 / ${index.chunks.length} 个文本块`);
  if (!API_KEY) console.warn(`${TAG} 未检测到 DEEPSEEK_API_KEY，请在项目根目录 .env 中填写后重启服务`);
});
