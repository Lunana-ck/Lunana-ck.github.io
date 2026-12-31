#!/usr/bin/env node
/**
 * 构建站内问答助手（RAG）检索索引
 *
 * 扫描 src/content 下的全部内容集合，按标题段落切分为文本块，
 * 输出到 public/agent-index.json，供 server/agent.mjs 检索使用。
 *
 * 用法：npm run agent:index（dev / build 前会自动执行）
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIR = path.join(ROOT, 'src', 'content');
const OUTPUT_PATH = path.join(ROOT, 'public', 'agent-index.json');
const TAG = '[agent-index]';

const COLLECTIONS = [
  { name: 'kb', type: '知识库', url: (id) => `/kb/${id}/` },
  { name: 'cases', type: '实战案例', url: (id) => `/cases/${id}/` },
  { name: 'projects', type: '个人作品', url: (id) => `/portfolio/${id}/` },
  { name: 'posts', type: '分析文章', url: (id) => `/blog/${id}/` },
  { name: 'iterations', type: '迭代日志', url: (id) => `/iterations/${id}/` },
];

const MAX_CHUNK = 900;

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: {}, body: raw };
  let data = {};
  try {
    const parsed = yaml.load(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
  } catch {
    data = {};
  }
  return { data, body: raw.slice(match[0].length) };
}

function cleanMarkdown(body) {
  return String(body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '- ')
    .replace(/[*_`~]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按二级/三级标题切段，超长段落再按段落边界拆分 */
function chunkBody(title, body) {
  const lines = String(body || '').split('\n');
  const sections = [];
  let current = { heading: '', lines: [] };
  for (const line of lines) {
    const match = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (match) {
      sections.push(current);
      current = { heading: match[1].replace(/[#*`]/g, '').trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  const chunks = [];
  for (const section of sections) {
    const text = cleanMarkdown(section.lines.join('\n'));
    if (text.length < 40) continue;
    const prefix = section.heading ? `${title} · ${section.heading}` : title;
    if (text.length <= MAX_CHUNK) {
      chunks.push(`${prefix}\n${text}`);
      continue;
    }
    const paragraphs = text.split(/\n{2,}/);
    let buffer = '';
    for (const paragraph of paragraphs) {
      if (buffer && buffer.length + paragraph.length > MAX_CHUNK) {
        chunks.push(`${prefix}\n${buffer.trim()}`);
        buffer = '';
      }
      buffer += `${paragraph}\n\n`;
    }
    if (buffer.trim().length >= 40) chunks.push(`${prefix}\n${buffer.trim()}`);
  }
  return chunks;
}

function build() {
  const docs = [];
  const chunks = [];

  for (const collection of COLLECTIONS) {
    const dir = path.join(CONTENT_DIR, collection.name);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.md')).sort();
    for (const file of files) {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      const { data, body } = parseFrontmatter(raw);
      if (data.draft === true) continue;
      const id = file.replace(/\.md$/, '');
      const title = String(data.title || id);
      const summary = String(data.description || data.summary || '').trim();
      const url = collection.url(id);
      const docId = `${collection.name}:${id}`;
      const doc = {
        id: docId,
        title,
        url,
        type: collection.type,
        summary,
        date: String(data.updatedAt || data.date || data.pubDate || ''),
      };
      docs.push(doc);

      const parts = chunkBody(title, body);
      if (summary) {
        chunks.push({ docId, title, url, type: collection.type, text: `${title}\n${summary}` });
      }
      for (const text of parts) {
        chunks.push({ docId, title, url, type: collection.type, text });
      }
    }
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    docs,
    chunks,
  };
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(payload)}\n`, 'utf8');
  console.log(`${TAG} 索引构建完成：${docs.length} 篇文档，${chunks.length} 个文本块 → public/agent-index.json`);
}

build();
