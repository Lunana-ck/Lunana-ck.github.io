#!/usr/bin/env node
/**
 * GitHub → LUNA AI Studio 内容同步
 *
 * 1. 技术资讯：按 topic 搜索近期活跃的高星仓库 → src/data/github-news.json
 * 2. 作品集：同步账号下的公开仓库 → src/content/projects/github-<repo>.md
 *
 * 用法：
 *   npm run sync:github          手动同步一次
 *   npm run dev / build          会自动先执行一次（可用 SKIP_GITHUB_SYNC=1 跳过）
 *
 * 无网络、无 token 或触发限流时会自动跳过并保留上一次的结果，不阻塞构建。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = process.env.GITHUB_CONFIG || path.join(ROOT, 'github.config.json');
const NEWS_PATH = path.join(ROOT, 'src', 'data', 'github-news.json');
const PROJECTS_DIR = path.join(ROOT, 'src', 'content', 'projects');
const MANIFEST_PATH = path.join(ROOT, 'scripts', '.github-sync-manifest.json');
const TAG = '[github]';

const API = 'https://api.github.com';

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function resolveToken(config) {
  const envName = config.tokenEnv || 'GITHUB_TOKEN';
  if (process.env[envName]) return process.env[envName].trim();
  try {
    const token = execSync('gh auth token', {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    })
      .toString()
      .trim();
    return token || '';
  } catch {
    return '';
  }
}

function makeHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'luna-ai-studio-sync',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJson(url, token, { timeout = 12000 } = {}) {
  const response = await fetch(url, {
    headers: makeHeaders(token),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    const error = new Error(`GitHub API ${response.status} ${response.statusText}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function fetchText(url, token, { timeout = 12000 } = {}) {
  const response = await fetch(url, {
    headers: { ...makeHeaders(token), Accept: 'application/vnd.github.raw+json' },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) return '';
  return response.text();
}

function daysAgo(days) {
  const date = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function saveManifest(manifest) {
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/** 各方向按 star 数排序后轮流取一个，保证首页/列表不被单一方向刷屏 */
function interleaveByCategory(items, max) {
  const groups = new Map();
  for (const item of items) {
    const list = groups.get(item.category) || [];
    list.push(item);
    groups.set(item.category, list);
  }
  for (const list of groups.values()) list.sort((a, b) => b.stars - a.stars);
  const queues = [...groups.values()];
  const result = [];
  let round = 0;
  while (result.length < max && queues.some((queue) => queue.length > round)) {
    for (const queue of queues) {
      if (queue[round] && result.length < max) result.push(queue[round]);
    }
    round += 1;
  }
  return result;
}

/* ---------------- 技术资讯 ---------------- */

async function syncNews(config, token) {
  const newsConfig = config.news || {};
  const queries = newsConfig.queries || [];
  const perQuery = newsConfig.perQuery || 6;
  const max = newsConfig.max || 24;
  const recent = daysAgo(newsConfig.recentDays || 21);
  const seen = new Map();

  for (let i = 0; i < queries.length; i++) {
    const { label, q } = queries[i];
    const query = String(q).replaceAll('@recent', recent);
    const url = `${API}/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${perQuery}`;
    try {
      const data = await fetchJson(url, token);
      for (const repo of data.items || []) {
        if (seen.has(repo.full_name)) continue;
        seen.set(repo.full_name, {
          id: repo.full_name,
          name: repo.name,
          fullName: repo.full_name,
          url: repo.html_url,
          description: repo.description || '',
          stars: repo.stargazers_count || 0,
          forks: repo.forks_count || 0,
          language: repo.language || '',
          topics: (repo.topics || []).slice(0, 5),
          category: label,
          updatedAt: repo.pushed_at || repo.updated_at,
        });
      }
    } catch (error) {
      console.warn(`${TAG} 资讯查询失败（${label}）：${error.message}`);
      // 网络不可达时直接放弃后续请求，避免反复超时
      if (!error.status) break;
      if (error.status === 403 || error.status === 429) break;
    }
    if (i < queries.length - 1) await sleep(token ? 400 : 1500);
  }

  const items = interleaveByCategory([...seen.values()], max);
  if (!items.length) {
    console.log(`${TAG} 未获取到资讯数据，保留上一次结果`);
    return 0;
  }

  fs.mkdirSync(path.dirname(NEWS_PATH), { recursive: true });
  const payload = {
    updatedAt: new Date().toISOString(),
    source: 'GitHub Search API',
    items,
  };
  fs.writeFileSync(NEWS_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return items.length;
}

/* ---------------- 仓库 → 作品集 ---------------- */

function slugify(input, fallback = 'repo') {
  const slug = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function cleanReadme(raw) {
  let text = String(raw || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '') // 徽章
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\r/g, '');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > 1800) text = `${text.slice(0, 1800).trim()}…`;
  return text;
}

function extractHighlights(raw) {
  const lines = String(raw || '').split('\n');
  const out = [];
  for (const line of lines) {
    const match = line.match(/^\s*[-*+]\s+(.+)$/);
    if (!match) continue;
    const text = match[1]
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`*_]/g, '')
      .trim();
    if (!text || text.length < 6 || text.length > 90) continue;
    out.push(text);
    if (out.length >= 4) break;
  }
  return out;
}

function toMarkdown(data, body) {
  const clean = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) continue;
    clean[key] = value;
  }
  const frontmatter = yaml.dump(clean, { lineWidth: 0, noRefs: true }).trim();
  return `---\n${frontmatter}\n---\n\n${String(body || '').trim()}\n`;
}

async function syncProjects(config, token) {
  const projectConfig = config.projects || {};
  const username = config.username;
  if (!username) return null;

  let repos;
  try {
    repos = await fetchJson(`${API}/users/${encodeURIComponent(username)}/repos?per_page=100&sort=updated`, token);
  } catch (error) {
    console.warn(`${TAG} 仓库列表获取失败：${error.message}，保留上一次结果`);
    return null;
  }

  const include = (projectConfig.include || []).map((name) => name.toLowerCase());
  const exclude = (projectConfig.exclude || []).map((name) => name.toLowerCase());
  const excludePatterns = (projectConfig.excludePatterns || []).map((p) => new RegExp(p, 'i'));
  const selected = (repos || [])
    .filter((repo) => !repo.private)
    .filter((repo) => projectConfig.includeForks || !repo.fork)
    .filter((repo) => !exclude.includes(repo.name.toLowerCase()))
    .filter((repo) => !excludePatterns.some((pattern) => pattern.test(repo.name)))
    .filter((repo) => !include.length || include.includes(repo.name.toLowerCase()))
    .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0) || new Date(b.pushed_at) - new Date(a.pushed_at))
    .slice(0, projectConfig.max || 6);

  if (!selected.length) {
    console.log(`${TAG} 没有符合条件（公开）的仓库，跳过作品集同步`);
    return [];
  }

  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  const generated = [];
  const now = Date.now();

  for (let i = 0; i < selected.length; i++) {
    const repo = selected[i];
    const rawReadme = await fetchText(`${API}/repos/${repo.full_name}/readme`, token);
    const summary = (repo.description || `${repo.name} · GitHub 开源仓库`).replace(/\s+/g, ' ').trim();
    const pushedAt = repo.pushed_at ? new Date(repo.pushed_at) : null;
    const active = pushedAt ? now - pushedAt.getTime() < 90 * 24 * 60 * 60 * 1000 : false;
    const stack = [repo.language, ...(repo.topics || [])].filter(Boolean).slice(0, 6);
    const highlights = extractHighlights(rawReadme);
    const links = { github: repo.html_url };
    if (repo.homepage && /^https?:\/\//.test(repo.homepage)) links.demo = repo.homepage;

    const frontmatter = {
      title: repo.name,
      summary: summary.length > 140 ? `${summary.slice(0, 140)}…` : summary,
      role: projectConfig.role || '独立开发',
      period: pushedAt ? `${pushedAt.getFullYear()} · 更新于 ${repo.pushed_at.slice(0, 10)}` : '',
      status: active ? '持续迭代' : '已上线',
      stack,
      highlights,
      links,
      order: (projectConfig.orderStart || 30) + i,
      draft: false,
    };

    const bodyParts = [summary];
    if (repo.topics?.length) bodyParts.push(`**主题**：${repo.topics.map((t) => `\`${t}\``).join(' · ')}`);
    const readme = cleanReadme(rawReadme);
    if (readme) bodyParts.push(`## README 摘要\n\n${readme}`);
    bodyParts.push(`[在 GitHub 查看仓库](${repo.html_url})`);

    const id = `github-${slugify(repo.name)}`;
    const file = path.join(PROJECTS_DIR, `${id}.md`);
    fs.writeFileSync(file, toMarkdown(frontmatter, bodyParts.join('\n\n')), 'utf8');
    generated.push(path.relative(ROOT, file));
  }

  return generated;
}

async function run() {
  if (process.env.SKIP_GITHUB_SYNC === '1') {
    console.log(`${TAG} SKIP_GITHUB_SYNC=1，跳过同步`);
    return;
  }
  const config = loadConfig();
  if (!config) {
    console.log(`${TAG} 未找到 github.config.json，跳过同步`);
    return;
  }

  const token = resolveToken(config);
  if (!token) console.log(`${TAG} 未检测到 GitHub token，将使用匿名请求（限额较低）`);

  const manifest = loadManifest();
  const nextManifest = { ...manifest };

  const newsCount = await syncNews(config, token);
  if (newsCount) console.log(`${TAG} 技术资讯已更新：${newsCount} 个仓库`);

  try {
    const generated = await syncProjects(config, token);
    if (generated !== null) {
      for (const relPath of manifest.projects || []) {
        if (!generated.includes(relPath)) fs.rmSync(path.join(ROOT, relPath), { force: true });
      }
      nextManifest.projects = generated;
      console.log(`${TAG} 作品集仓库已同步：${generated.length} 个`);
    }
  } catch (error) {
    console.warn(`${TAG} 作品集同步失败，已跳过：${error.message}`);
  }

  saveManifest(nextManifest);
}

run();
