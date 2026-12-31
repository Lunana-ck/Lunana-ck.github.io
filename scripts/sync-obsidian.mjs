#!/usr/bin/env node
/**
 * Obsidian → LUNA AI Studio 内容同步
 *
 * - 作品集：扫描 Obsidian 中 frontmatter 为 `type: project` 且 `publish: true` 的笔记
 * - 持续迭代：同步已发布项目下 `进度日志/` 目录中的日志
 * - 知识库：同步专用知识库目录（默认 Obsidian-Projects/LUNA-KB）中 `publish: true` 的笔记
 *
 * 用法：
 *   npm run sync        手动同步一次
 *   npm run sync:watch  监听 vault 变更并自动同步（开发时配合使用）
 *   npm run dev / build 会自动先执行一次同步
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIR = path.join(ROOT, 'src', 'content');
const PUBLIC_OBSIDIAN_DIR = path.join(ROOT, 'public', 'obsidian');
const MANIFEST_PATH = path.join(ROOT, 'scripts', '.obsidian-sync-manifest.json');
const CONFIG_PATH = process.env.OBSIDIAN_CONFIG || path.join(ROOT, 'obsidian.config.json');

const TAG = '[obsidian]';

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function resolveVault(config, name) {
  const vault = config.vaults?.[name];
  return vault ? path.resolve(vault) : null;
}

function walkFiles(dir, { excludeDirs = [], extensions = ['.md'] } = {}) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || excludeDirs.includes(entry.name)) continue;
        stack.push(full);
      } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
        out.push(full);
      }
    }
  }
  return out.sort();
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: {}, body: raw };
  let data = {};
  try {
    const parsed = yaml.load(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
  } catch (error) {
    console.warn(`${TAG} frontmatter 解析失败，已按无 frontmatter 处理：${error.message}`);
  }
  return { data, body: raw.slice(match[0].length) };
}

function slugify(input, fallback = 'untitled') {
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

function toISODate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function normalizeList(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).replace(/^#/, '').trim()).filter(Boolean);
  }
  return String(value)
    .split(/[,，\n]+/)
    .map((item) => item.replace(/^#/, '').trim())
    .filter(Boolean);
}

function truncate(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function extractTitle(body) {
  const match = body.match(/^#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : '';
}

function stripMd(text) {
  return String(text || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || String(target).split('/').pop())
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~>]/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstParagraph(body) {
  const lines = String(body || '').split('\n');
  const skipSections = /相关资源|关联|任务清单|进度日志|资源|链接|参考/;
  const collected = [];
  let skipping = false;
  for (const line of lines) {
    const text = line.trim();
    const heading = text.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      if (collected.length) break;
      skipping = skipSections.test(heading[1]);
      continue;
    }
    if (text.startsWith('# ')) continue;
    if (skipping) continue;
    if (!text) {
      if (collected.length) break;
      continue;
    }
    if (text.startsWith('<!--') || text.startsWith('![') || text.startsWith('|') || text.startsWith('---')) {
      if (collected.length) break;
      continue;
    }
    if (text.includes('/Users/')) continue;
    collected.push(text);
    if (collected.length >= 2) break;
  }
  return stripMd(collected.join(' '));
}

/** 清理摘要类短文本：去掉本机路径与多余空白 */
function sanitizeText(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => !line.includes('/Users/'))
    .join(' ')
    .replace(/\/Users\/[^\s`'")\]]+/g, '~')
    .replace(/\s+/g, ' ')
    .trim();
}

function sectionText(body, names) {
  const lines = String(body || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^##\s+(.+?)\s*$/);
    if (!match) continue;
    const title = match[1].replace(/[#*]/g, '').trim();
    if (!names.some((name) => title.includes(name))) continue;
    const collected = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (/^#{1,2}\s/.test(lines[j])) break;
      const text = lines[j].trim();
      if (!text || text.startsWith('<!--')) continue;
      collected.push(text);
      if (collected.length >= 3) break;
    }
    const result = stripMd(collected.join(' '));
    if (result) return result;
  }
  return '';
}

function stripLeadingTitle(body, title) {
  const lines = String(body || '').split('\n');
  const index = lines.findIndex((line) => line.trim());
  if (index >= 0) {
    const match = lines[index].match(/^#\s+(.+?)\s*$/);
    if (match && (match[1].trim() === title || match[1].trim().includes(title) || title.includes(match[1].trim()))) {
      lines.splice(index, 1);
    }
  }
  return lines.join('\n');
}

function pruneEmptySections(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,3}\s/.test(line)) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j >= lines.length || /^#{1,3}\s/.test(lines[j])) continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function buildAssetIndex(vaultRoot) {
  const index = new Map();
  if (!vaultRoot || !fs.existsSync(vaultRoot)) return index;
  for (const file of walkFiles(vaultRoot, { extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'] })) {
    const name = path.basename(file);
    if (!index.has(name)) index.set(name, file);
  }
  return index;
}

function resolveAsset(target, ctx) {
  const clean = String(target).split('|')[0].trim();
  const byName = ctx.assetIndex.get(path.basename(clean));
  if (byName) return byName;
  const byPath = path.join(ctx.vaultRoot, clean);
  if (fs.existsSync(byPath)) return byPath;
  return null;
}

function cleanObsidian(body, ctx) {
  let text = String(body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/%%[\s\S]*?%%/g, '');

  // 图片嵌入 ![[file.png]] → 复制到 public/obsidian 并改写为 Markdown 图片
  text = text.replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => {
    const file = resolveAsset(target, ctx);
    if (!file) return '';
    const ext = path.extname(file);
    const name = `${ctx.slug}-${slugify(path.basename(file, ext))}${ext.toLowerCase()}`;
    fs.mkdirSync(PUBLIC_OBSIDIAN_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(PUBLIC_OBSIDIAN_DIR, name));
    const alt = alias ? String(alias).split('|')[0] : path.basename(file, ext);
    return `![${alt}](/obsidian/${name})`;
  });

  // 双链 [[note|alias]] → 纯文本
  text = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => {
    if (alias) return alias;
    return String(target).split('#')[0].split('/').pop() || String(target);
  });

  // Callout > [!note] 标题 → 引用块
  text = text.replace(/^>\s*\[!([\w-]+)\]\s*(.*)$/gm, (_, type, title) => `> **${title || type}**`);

  // 去掉暴露本机路径 / 本地资源清单的行，其余绝对路径折叠为 ~
  text = text
    .split('\n')
    .filter((line) => !line.includes('/Users/'))
    .filter((line) => !/^\s*[-*]\s*(Cursor|本目录|代码|路径|Vault|vault)[:：]/.test(line))
    .join('\n')
    .replace(/\/Users\/[^\s`'")\]]+/g, '~');

  return pruneEmptySections(text).replace(/\n{3,}/g, '\n\n').trim();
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

function writeContent(collection, id, markdown) {
  const dir = path.join(CONTENT_DIR, collection);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.md`);
  fs.writeFileSync(file, markdown, 'utf8');
  return path.relative(ROOT, file);
}

function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//.test(value);
}

function collectPublishedProjects(config, vaultRoot) {
  const excludeDirs = config.projects.excludeDirs || [];
  const projects = [];
  for (const file of walkFiles(vaultRoot, { excludeDirs })) {
    const raw = fs.readFileSync(file, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    if (data.type !== 'project') continue;
    if (config.projects.requirePublish && data.publish !== true) continue;
    const title = String(data.title || extractTitle(body) || path.basename(file, '.md')).trim();
    const slug = slugify(data.slug || title);
    projects.push({ file, dir: path.dirname(file), data, body, title, slug });
  }
  return projects;
}

function syncProjects(config, vaultRoot, ctx) {
  const generated = [];
  const statusMap = config.projects.statusMap || {};
  for (const project of collectPublishedProjects(config, vaultRoot)) {
    const { data, body, title, slug } = project;
    const summary = sanitizeText(
      data.summary ||
        data.latest_change ||
        sectionText(body, ['项目目标', '项目简介', '项目描述']) ||
        firstParagraph(body) ||
        `${title} 项目`,
    );
    const progressValue = data.progress === undefined || data.progress === null || data.progress === '' ? NaN : Number(data.progress);
    const links = {};
    if (isHttpUrl(data.demo || data.links?.demo)) links.demo = data.demo || data.links.demo;
    if (isHttpUrl(data.github || data.links?.github)) links.github = data.github || data.links.github;
    const cleaned = cleanObsidian(stripLeadingTitle(body, title), { ...ctx, slug });

    const frontmatter = {
      title,
      summary: truncate(summary, 160),
      role: data.role ? String(data.role) : '',
      period: data.period ? String(data.period) : '',
      status: statusMap[String(data.status ?? '').toLowerCase()] || '进行中',
      stack: normalizeList(data.stack ?? data.tech_stack ?? data.tech),
      highlights: normalizeList(data.highlights),
      links,
      progress: Number.isFinite(progressValue) ? Math.max(0, Math.min(100, Math.round(progressValue))) : undefined,
      order: typeof data.order === 'number' ? data.order : 20,
    };
    generated.push(writeContent('projects', slug, toMarkdown(frontmatter, cleaned)));
  }
  return generated;
}

function syncIterations(config, vaultRoot, ctx) {
  const generated = [];
  const logFolder = config.iterations?.logFolder || '进度日志';
  const excludeDirs = config.projects.excludeDirs || [];
  for (const project of collectPublishedProjects(config, vaultRoot)) {
    const logDir = path.join(project.dir, logFolder);
    if (!fs.existsSync(logDir)) continue;
    for (const file of walkFiles(logDir, { excludeDirs })) {
      const raw = fs.readFileSync(file, 'utf8');
      const { data, body } = parseFrontmatter(raw);
      const base = path.basename(file, '.md');
      const date =
        (base.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] ||
        toISODate(data.date) ||
        toISODate(fs.statSync(file).mtime);
      if (!date) continue;
      const heading = extractTitle(body);
      const title = String(data.title || heading || `${date} 进度日志`).trim();
      const summary = sanitizeText(
        data.summary ||
          sectionText(body, ['背景', '目标', '摘要']) ||
          firstParagraph(body) ||
          `${project.title} 在 ${date} 的进度记录`,
      );
      const id = `${project.slug}-${date}`;
      const cleaned = cleanObsidian(stripLeadingTitle(body, title), { ...ctx, slug: id });
      const tags = normalizeList(data.tags);
      const frontmatter = {
        title,
        summary: truncate(summary, 140),
        project: project.title,
        projectHref: `/portfolio/${project.slug}/`,
        version: data.version ? String(data.version) : undefined,
        date,
        tags: tags.length ? tags : ['迭代日志'],
      };
      generated.push(writeContent('iterations', id, toMarkdown(frontmatter, cleaned)));
    }
  }
  return generated;
}

function syncKb(config, kbRoot, ctx) {
  if (!fs.existsSync(kbRoot)) return null;
  const generated = [];
  const used = new Set();
  for (const file of walkFiles(kbRoot, { excludeDirs: config.kb.excludeDirs || [] })) {
    const raw = fs.readFileSync(file, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    if (config.kb.requirePublish && data.publish !== true) continue;
    const rel = path.relative(kbRoot, file);
    const folder = path.dirname(rel) === '.' ? '' : path.dirname(rel).split(path.sep)[0];
    const title = String(data.title || extractTitle(body) || path.basename(file, '.md')).trim();
    let slug = slugify(data.slug || title);
    if (used.has(slug)) slug = `${slug}-${used.size + 1}`;
    used.add(slug);
    const description = sanitizeText(
      data.description || firstParagraph(body) || `${title} · 来自 Obsidian 知识库`,
    );
    const updatedAt = toISODate(data.updatedAt || data.updated || data.date) || toISODate(fs.statSync(file).mtime);
    const cleaned = cleanObsidian(stripLeadingTitle(body, title), { ...ctx, slug });
    const frontmatter = {
      title,
      description: truncate(description, 150),
      category: String(
        data.category || config.kb.categoryMap?.[folder] || folder || config.kb.defaultCategory || '未分类',
      ).trim(),
      tags: normalizeList(data.tags),
      updatedAt,
    };
    generated.push(writeContent('kb', slug, toMarkdown(frontmatter, cleaned)));
  }
  return generated;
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

function runSync() {
  const config = loadConfig();
  if (!config) {
    console.log(`${TAG} 未找到 obsidian.config.json，跳过同步`);
    return;
  }
  const manifest = loadManifest();
  const nextManifest = { ...manifest };
  const results = {};

  const syncCollection = (name, fn) => {
    try {
      const generated = fn();
      if (generated === null) {
        console.log(`${TAG} ${name}: 目录不存在，跳过（保留上次同步结果）`);
        return;
      }
      const previous = manifest[name] || [];
      for (const relPath of previous) {
        if (!generated.includes(relPath)) fs.rmSync(path.join(ROOT, relPath), { force: true });
      }
      nextManifest[name] = generated;
      results[name] = generated.length;
    } catch (error) {
      console.warn(`${TAG} ${name}: 同步失败，已跳过（${error.message}）`);
    }
  };

  const projectsVault = resolveVault(config, config.projects.vault);
  if (projectsVault && fs.existsSync(projectsVault)) {
    const ctx = { vaultRoot: projectsVault, assetIndex: buildAssetIndex(projectsVault) };
    syncCollection('projects', () => syncProjects(config, projectsVault, ctx));
    syncCollection('iterations', () => syncIterations(config, projectsVault, ctx));
  } else {
    console.log(`${TAG} 作品 vault 不存在：${projectsVault ?? '(未配置)'}，跳过作品与进度同步`);
  }

  const kbVault = resolveVault(config, config.kb.vault);
  if (kbVault && fs.existsSync(kbVault)) {
    const ctx = { vaultRoot: kbVault, assetIndex: buildAssetIndex(kbVault) };
    syncCollection('kb', () => syncKb(config, kbVault, ctx));
  } else {
    console.log(`${TAG} 知识库目录不存在：${kbVault ?? '(未配置)'}，跳过知识库同步`);
  }

  saveManifest(nextManifest);
  const summary = Object.entries(results)
    .map(([name, count]) => `${name} ${count}`)
    .join('，');
  console.log(`${TAG} 同步完成${summary ? `：${summary}` : ''}`);
}

runSync();

if (process.argv.includes('--watch')) {
  const config = loadConfig();
  if (config) {
    const roots = [...new Set(Object.values(config.vaults || {}).filter(Boolean))];
    let timer = null;
    const schedule = (filename) => {
      if (filename && !String(filename).endsWith('.md')) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        console.log(`${TAG} 检测到 Obsidian 变更，重新同步…`);
        runSync();
      }, 600);
    };
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      try {
        fs.watch(root, { recursive: true }, (_event, filename) => schedule(filename));
        console.log(`${TAG} 监听中：${root}`);
      } catch (error) {
        console.warn(`${TAG} 无法监听 ${root}：${error.message}`);
      }
    }
  }
}
