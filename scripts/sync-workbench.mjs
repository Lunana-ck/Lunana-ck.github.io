#!/usr/bin/env node
/**
 * LUNA 工作台数据同步与 AI 摘要
 *
 * 数据来源：
 * - Obsidian：Daily Worklogs（任务）、_Meetings（会议）、_Reports（周报）、项目 README 待办
 * - private/workbench/：本地私有目录（已 gitignore），存放目标与收入、inbox 投递的邮件/企微/Cursor 内容
 * - GitHub：公开事件动态 + 已有技术资讯
 * - RSS：Hacker News / arXiv 等（可在 workbench.config.json 配置）
 *
 * 输出：
 * - 公开：src/data/workbench/digest.json（每日 AI 行业摘要）、activity.json（GitHub 动态）
 * - 私有：private/workbench/*.json（任务、会议、邮件/企微/Cursor、周复盘、目标收入），不会提交到 GitHub
 *
 * 用法：
 *   npm run sync:workbench        同步并生成摘要（有 DEEPSEEK_API_KEY 时调用 DeepSeek）
 *   npm run sync:workbench -- --no-ai   只用规则兜底，不调用模型
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDeepSeek, parseJsonLoose } from './lib/deepseek.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = process.env.WORKBENCH_CONFIG || path.join(ROOT, 'workbench.config.json');
const PRIVATE_DIR = path.join(ROOT, 'private', 'workbench');
const INBOX_DIR = path.join(PRIVATE_DIR, 'inbox');
const DATA_DIR = path.join(ROOT, 'src', 'data', 'workbench');
const TAG = '[workbench]';
const NO_AI = process.argv.includes('--no-ai');

const GOALS_TEMPLATE = `# 目标与收入追踪

> 本文件位于 private/ 目录（已加入 .gitignore），只在本地可见，不会提交到 GitHub。
>
> 目标写法：\`- [ ] 目标名称 | 进度 40% | 截止 2026-12-31\`
> 收入写法：Markdown 表格，列为 \`日期 | 来源 | 金额 | 备注\`

## 目标

<!-- 示例：- [ ] 上线 LUNA AI Studio 工作台 | 进度 30% | 截止 2027-03-31 -->

## 收入

| 日期 | 来源 | 金额 | 备注 |
| --- | --- | --- | --- |
`;

const INBOX_README = `# inbox 投递说明

把邮件、企微、Cursor 会话等原始内容保存为 .md / .txt 文件放进本目录，
运行 \`npm run sync:workbench\` 后会自动生成摘要并出现在工作台（仅本地可见）。

建议在文件开头写 frontmatter：

\`\`\`md
---
type: mail        # mail | wecom | cursor | meeting
title: 某封邮件主题
date: 2026-12-31
source: 发件人/群名/工具名
---

正文内容……
\`\`\`
`;

/* ---------------- 基础工具 ---------------- */

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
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
  } catch {
    data = {};
  }
  return { data, body: raw.slice(match[0].length) };
}

function stripMd(text) {
  return String(text || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || String(target).split('/').pop())
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~>#]/g, ' ')
    .replace(/\/Users\/[^\s]+/g, '~')
    .replace(/\s+/g, ' ')
    .trim();
}

function toISODate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function todayShanghai() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function truncate(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function extractCheckboxes(body) {
  const items = [];
  for (const line of String(body || '').split('\n')) {
    const match = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (!match) continue;
    const text = stripMd(match[2]).replace(/\s*#[\p{L}\p{N}_-]+/gu, '').trim();
    if (!text) continue;
    items.push({ text: truncate(text, 160), done: match[1].toLowerCase() === 'x' });
  }
  return items;
}

function extractSections(body) {
  const sections = {};
  let current = '';
  let buffer = [];
  const flush = () => {
    if (current && buffer.length) {
      const text = stripMd(buffer.join('\n'));
      if (text) sections[current] = text;
    }
  };
  for (const line of String(body || '').split('\n')) {
    const match = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (match) {
      flush();
      current = match[1].replace(/[#*`]/g, '').trim();
      buffer = [];
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

function findSection(sections, names) {
  for (const [key, value] of Object.entries(sections)) {
    if (names.some((name) => key.includes(name))) return value;
  }
  return '';
}

/* ---------------- 任务整理 ---------------- */

function collectTasks(config, vaultRoot) {
  const max = config.tasks?.max || 80;
  const recentDays = config.tasks?.recentDays || 120;
  const cutoff = Date.now() - recentDays * 24 * 3600 * 1000;
  const map = new Map();

  const addTask = ({ rawText, done, date, source, project }) => {
    const tags = [...rawText.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((m) => m[1]);
    const text = stripMd(rawText.replace(/#[\p{L}\p{N}_-]+/gu, '')).trim();
    if (!text) return;
    const key = text.toLowerCase();
    const existing = map.get(key);
    if (existing) {
      if (!existing.done && done) existing.done = true;
      return;
    }
    const category = tags.some((tag) => /个人|生活/.test(tag))
      ? '个人'
      : tags.some((tag) => /学习|成长/.test(tag))
        ? '学习'
        : '工作';
    map.set(key, {
      id: `task-${date || 'undated'}-${map.size + 1}`,
      text: truncate(text, 160),
      done,
      date: date || '',
      source,
      project: project || '',
      tags: tags.slice(0, 3),
      category,
    });
  };

  if (vaultRoot) {
    const sources = [
      { dir: path.join(vaultRoot, config.obsidian.worklogs || 'Daily Worklogs'), projectFrom: 'section' },
      { dir: path.join(vaultRoot, config.obsidian.meetings || '_Meetings'), projectFrom: 'folder' },
    ];

    for (const source of sources) {
      for (const file of walkFiles(source.dir, { excludeDirs: ['Archive', 'Templates', 'attachments'] })) {
        const base = path.basename(file);
        if (/^README\.md$/i.test(base) || base.includes('在此新建')) continue;
        const raw = fs.readFileSync(file, 'utf8');
        const date =
          (base.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] ||
          toISODate(parseFrontmatter(raw).data.date) ||
          toISODate(fs.statSync(file).mtime);
        if (!date || new Date(`${date}T00:00:00`).getTime() < cutoff) continue;
        const { body } = parseFrontmatter(raw);
        const rel = path.relative(source.dir, file);
        const folder = rel.includes(path.sep) ? rel.split(path.sep)[0] : '';
        let section = '';
        for (const line of body.split('\n')) {
          const heading = line.match(/^#{2,4}\s+(.+?)\s*$/);
          if (heading) {
            section = heading[1].trim();
            continue;
          }
          const match = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
          if (!match) continue;
          addTask({
            rawText: match[2],
            done: match[1].toLowerCase() === 'x',
            date,
            source: path.relative(vaultRoot, file).replace(/\.md$/, ''),
            project:
              source.projectFrom === 'folder'
                ? folder
                : section && !/今日完成|待办|任务|计划|汇总/.test(section)
                  ? section
                  : '',
          });
        }
      }
    }

    // 项目根笔记中「待办 / 下一步 / 计划」等小节下的任务
    const excludeDirs = [
      'Archive', 'Templates', 'attachments', 'scripts', '_Meetings', '_Reports', '_Shared', '_Dashboard',
      'Daily Worklogs', 'LUNA-KB', '.obsidian',
    ];
    for (const file of walkFiles(vaultRoot, { excludeDirs })) {
      const rel = path.relative(vaultRoot, file);
      if (rel.split(path.sep).length > 2) continue;
      const raw = fs.readFileSync(file, 'utf8');
      const { data, body } = parseFrontmatter(raw);
      if (data.type !== 'project') continue;
      const date =
        toISODate(data.last_agent_sync) || toISODate(data.updated) || toISODate(fs.statSync(file).mtime);
      const project = String(data.title || path.basename(file, '.md'));
      let taskSection = false;
      for (const line of body.split('\n')) {
        const heading = line.match(/^#{2,4}\s+(.+?)\s*$/);
        if (heading) {
          taskSection = /待办|TODO|下一步|任务|行动|计划|Roadmap/i.test(heading[1]);
          continue;
        }
        if (!taskSection) continue;
        const match = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
        if (!match) continue;
        addTask({
          rawText: match[2],
          done: match[1].toLowerCase() === 'x',
          date,
          source: rel.replace(/\.md$/, ''),
          project,
        });
      }
    }
  }

  const items = [...map.values()].sort((a, b) => Number(a.done) - Number(b.done) || (a.date < b.date ? 1 : -1));
  const pending = items.filter((item) => !item.done).length;
  return {
    updatedAt: new Date().toISOString(),
    stats: { total: items.length, pending, done: items.length - pending },
    items: items.slice(0, max),
  };
}

/* ---------------- 会议总结 ---------------- */

async function summarizeMeeting(ai, meeting) {
  if (!ai.enabled || NO_AI || meeting.summary || meeting.content.length < 30) return;
  const content = await ai.chat(
    [
      {
        role: 'system',
        content:
          '你是会议纪要助手。请基于会议记录用中文输出 JSON：{"summary": "100字以内的摘要", "actionItems": ["待办1", "待办2"]}。不要编造记录中没有的内容。',
      },
      { role: 'user', content: meeting.content.slice(0, 3000) },
    ],
    { json: true, maxTokens: 500 },
  );
  const parsed = parseJsonLoose(content);
  if (parsed?.summary) meeting.summary = truncate(parsed.summary, 220);
  if (!meeting.actionItems.length && Array.isArray(parsed?.actionItems)) {
    meeting.actionItems = parsed.actionItems.map((text) => ({ text: truncate(text, 160), done: false })).slice(0, 6);
  }
}

async function collectMeetings(config, vaultRoot, ai) {
  const dir = vaultRoot ? path.join(vaultRoot, config.obsidian.meetings || '_Meetings') : '';
  const items = [];
  for (const file of walkFiles(dir, { excludeDirs: ['Templates', 'attachments', 'Archive'] })) {
    const base = path.basename(file);
    if (/^README\.md$/i.test(base) || base.includes('在此新建')) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const rel = path.relative(dir, file);
    const folder = rel.includes(path.sep) ? rel.split(path.sep)[0] : '';
    const date =
      toISODate(data.date) ||
      (base.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] ||
      toISODate(fs.statSync(file).mtime);
    const heading = (body.match(/^#\s+(.+?)\s*$/m) || [])[1] || '';
    const title = String(data.topic || heading || base.replace(/\.md$/, ''))
      .replace(/[—–-]\s*\d{4}-\d{2}-\d{2}.*$/, '')
      .trim();
    const participants = Array.isArray(data.participants)
      ? data.participants.map(String).filter(Boolean)
      : String(data.participants || '')
          .split(/[,，、]/)
          .map((s) => s.trim())
          .filter(Boolean);
    const sections = extractSections(body);
    const conclusion = findSection(sections, ['需求结论', '结论']);
    const points = findSection(sections, ['要点记录', '要点', '摘要']);
    const summary = truncate(conclusion || points || '', 220);
    const actionItems = extractCheckboxes(findSection(sections, ['待办', 'TODO', '行动']) || body).slice(0, 8);
    const content = truncate(stripMd(body), 1200);
    const meeting = {
      id: `${date || 'undated'}-${folder || 'meeting'}-${items.length + 1}`,
      title: truncate(title || '未命名会议', 80),
      date: date || '',
      project: String(data.project_slug || folder || '').trim(),
      participants,
      summary,
      actionItems,
      content,
      transcribed: Boolean(data.transcribed),
      source: rel.replace(/\.md$/, ''),
    };
    await summarizeMeeting(ai, meeting);
    items.push(meeting);
  }
  items.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { updatedAt: new Date().toISOString(), items };
}

/* ---------------- inbox：邮件 / 企微 / Cursor ---------------- */

const INBOX_TYPES = {
  mail: '邮件',
  wecom: '企微',
  cursor: 'Cursor',
  meeting: '会议',
};

function detectInboxType(name, data) {
  const raw = String(data.type || '').toLowerCase();
  if (INBOX_TYPES[raw]) return raw;
  if (/wecom|企微|wxwork/i.test(name)) return 'wecom';
  if (/cursor/i.test(name)) return 'cursor';
  if (/meeting|会议/i.test(name)) return 'meeting';
  return 'mail';
}

async function collectInbox(ai) {
  const items = [];
  for (const file of walkFiles(INBOX_DIR, { extensions: ['.md', '.txt'] })) {
    const base = path.basename(file);
    if (/^README/i.test(base)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const type = detectInboxType(base, data);
    const date =
      toISODate(data.date) ||
      (base.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] ||
      toISODate(fs.statSync(file).mtime);
    const heading = (body.match(/^#\s+(.+?)\s*$/m) || [])[1] || '';
    const title = String(data.title || heading || base.replace(/\.(md|txt)$/, '')).trim();
    const content = truncate(stripMd(body), 1500);
    const actionItems = extractCheckboxes(body).slice(0, 8);
    const item = {
      id: `${type}-${date || 'undated'}-${items.length + 1}`,
      type,
      typeLabel: INBOX_TYPES[type],
      title: truncate(title, 100),
      date: date || '',
      source: String(data.source || data.from || '').trim(),
      summary: truncate(String(data.summary || ''), 220),
      actionItems,
      content,
      file: base,
    };
    if (!item.summary && ai.enabled && !NO_AI && content.length >= 30) {
      const result = await ai.chat(
        [
          {
            role: 'system',
            content:
              '你是个人助理。请用中文总结下面的邮件/聊天/工作记录，输出 JSON：{"summary": "100字以内摘要", "actionItems": ["待办1"]}。只基于原文，不要编造。',
          },
          { role: 'user', content: `类型：${item.typeLabel}\n标题：${item.title}\n\n${content.slice(0, 3000)}` },
        ],
        { json: true, maxTokens: 500 },
      );
      const parsed = parseJsonLoose(result);
      if (parsed?.summary) item.summary = truncate(parsed.summary, 220);
      if (!item.actionItems.length && Array.isArray(parsed?.actionItems)) {
        item.actionItems = parsed.actionItems.map((text) => ({ text: truncate(text, 160), done: false })).slice(0, 6);
      }
    }
    if (!item.summary) item.summary = content ? truncate(content, 160) : '（内容为空）';
    items.push(item);
  }
  items.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { updatedAt: new Date().toISOString(), items };
}

/* ---------------- 目标与收入 ---------------- */

function parseGoalsAndIncome() {
  const goalsPath = path.join(PRIVATE_DIR, 'goals.md');
  if (!fs.existsSync(goalsPath)) {
    fs.mkdirSync(PRIVATE_DIR, { recursive: true });
    fs.writeFileSync(goalsPath, GOALS_TEMPLATE, 'utf8');
  }
  const raw = fs.readFileSync(goalsPath, 'utf8');
  const { body } = parseFrontmatter(raw);
  const goals = [];
  const records = [];
  let inIncome = false;

  for (const line of body.split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      inIncome = /收入/.test(heading[1]);
      continue;
    }
    if (inIncome) {
      if (!line.trim().startsWith('|')) continue;
      const cells = line.split('|').map((cell) => cell.trim()).filter((cell, index, arr) => !(index === 0 && !cell) && !(index === arr.length - 1 && !cell));
      if (cells.length < 3) continue;
      if (/^[-:\s]+$/.test(cells[0])) continue;
      if (/日期/.test(cells[0])) continue;
      const dateMatch = cells[0].match(/\d{4}-\d{2}(?:-\d{2})?/);
      const amount = Number.parseFloat(cells[2].replace(/[^\d.-]/g, ''));
      if (!dateMatch || !Number.isFinite(amount)) continue;
      records.push({
        date: dateMatch[0],
        source: cells[1] || '其他',
        amount,
        note: cells[3] || '',
      });
    } else {
      const match = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
      if (!match) continue;
      const done = match[1].toLowerCase() === 'x';
      const parts = match[2].split('|').map((part) => part.trim());
      const title = parts[0];
      if (!title) continue;
      const progressMatch = match[2].match(/进度\s*(\d{1,3})\s*%/);
      const dueMatch = match[2].match(/截止\s*(\d{4}-\d{2}-\d{2})/);
      const progress = progressMatch ? Math.min(100, Math.max(0, Number(progressMatch[1]))) : done ? 100 : 0;
      goals.push({
        title: truncate(title, 100),
        progress,
        due: dueMatch ? dueMatch[1] : '',
        done,
      });
    }
  }

  const bySource = {};
  const byMonth = {};
  for (const record of records) {
    bySource[record.source] = (bySource[record.source] || 0) + record.amount;
    const month = record.date.slice(0, 7);
    byMonth[month] = (byMonth[month] || 0) + record.amount;
  }
  const thisMonth = todayShanghai().slice(0, 7);
  records.sort((a, b) => (a.date < b.date ? 1 : -1));

  return {
    updatedAt: new Date().toISOString(),
    goals,
    income: {
      total: records.reduce((sum, record) => sum + record.amount, 0),
      thisMonth: byMonth[thisMonth] || 0,
      thisMonthLabel: thisMonth,
      bySource,
      months: Object.entries(byMonth)
        .map(([month, amount]) => ({ month, amount }))
        .sort((a, b) => (a.month < b.month ? -1 : 1)),
      records,
    },
  };
}

/* ---------------- 每周复盘 ---------------- */

function isoWeekInfo(dateStr) {
  const date = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const day = (date.getDay() + 6) % 7;
  const monday = new Date(date);
  monday.setDate(date.getDate() - day);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const year = thursday.getFullYear();
  const firstThursday = new Date(year, 0, 4);
  const week =
    1 +
    Math.round(
      ((thursday - firstThursday) / 86400000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7,
    );
  return {
    week: `${year}-W${String(week).padStart(2, '0')}`,
    start: toISODate(monday),
    end: toISODate(sunday),
  };
}

function collectIterations() {
  const dir = path.join(ROOT, 'src', 'content', 'iterations');
  const items = [];
  if (!fs.existsSync(dir)) return items;
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.md'))) {
    const raw = fs.readFileSync(path.join(dir, file), 'utf8');
    const { data } = parseFrontmatter(raw);
    const date = toISODate(data.date);
    if (!date) continue;
    items.push({
      date,
      title: String(data.title || file.replace(/\.md$/, '')),
      project: String(data.project || ''),
      version: String(data.version || ''),
    });
  }
  return items;
}

function collectReports(config, vaultRoot) {
  const dir = vaultRoot ? path.join(vaultRoot, config.obsidian.reports || '_Reports') : '';
  const reports = [];
  for (const file of walkFiles(dir)) {
    const raw = fs.readFileSync(file, 'utf8');
    const { data, body } = parseFrontmatter(raw);
    const base = path.basename(file, '.md');
    const text = truncate(stripMd(body), 1500);
    if (text.length < 20) continue;
    let date = toISODate(data.date);
    if (!date) {
      const match = base.match(/(\d{1,2})[.\-/](\d{1,2})/);
      if (match) {
        const year = new Date().getFullYear();
        date = `${year}-${String(match[1]).padStart(2, '0')}-${String(match[2]).padStart(2, '0')}`;
      }
    }
    if (!date) date = toISODate(fs.statSync(file).mtime);
    const heading = (body.match(/^#\s+(.+?)\s*$/m) || [])[1] || base;
    reports.push({ date, title: truncate(heading, 100), text });
  }
  return reports;
}

async function collectWeekly(config, vaultRoot, tasks, meetings, ai) {
  const iterations = collectIterations();
  const reports = collectReports(config, vaultRoot);
  const today = todayShanghai();
  const currentWeek = isoWeekInfo(today).week;
  const weeks = new Map();

  const ensureWeek = (dateStr) => {
    const info = isoWeekInfo(dateStr);
    if (!info) return null;
    if (!weeks.has(info.week)) {
      weeks.set(info.week, {
        ...info,
        tasksDone: [],
        tasksPending: [],
        meetings: [],
        iterations: [],
        reports: [],
      });
    }
    return weeks.get(info.week);
  };

  ensureWeek(today);
  for (const task of tasks.items) {
    const week = ensureWeek(task.date);
    if (!week) continue;
    (task.done ? week.tasksDone : week.tasksPending).push(task);
  }
  for (const meeting of meetings.items) {
    const week = ensureWeek(meeting.date || today);
    if (week) week.meetings.push(meeting);
  }
  for (const iteration of iterations) {
    const week = ensureWeek(iteration.date);
    if (week) week.iterations.push(iteration);
  }
  for (const report of reports) {
    const week = ensureWeek(report.date);
    if (week) week.reports.push(report);
  }

  const sorted = [...weeks.values()].sort((a, b) => (a.start < b.start ? 1 : -1)).slice(0, 6);
  const result = [];

  for (const week of sorted) {
    const stats = {
      tasksDone: week.tasksDone.length,
      tasksPending: week.tasksPending.length,
      meetings: week.meetings.length,
      iterations: week.iterations.length,
      reports: week.reports.length,
    };
    const fallback = {
      summary: `本周完成 ${stats.tasksDone} 项任务，推进 ${stats.iterations} 条项目迭代，参与 ${stats.meetings} 场会议；仍有 ${stats.tasksPending} 项待办待处理。`,
      highlights: [
        ...week.iterations.slice(0, 3).map((item) => `${item.project ? `${item.project}：` : ''}${item.title}`),
        ...week.tasksDone.slice(0, 2).map((task) => `完成：${task.text}`),
      ].slice(0, 5),
      nextWeek: week.tasksPending.slice(0, 5).map((task) => task.text),
    };

    let autoSummary = fallback.summary;
    let highlights = fallback.highlights;
    let nextWeek = fallback.nextWeek;

    const hasMaterial = stats.tasksDone + stats.iterations + stats.meetings + stats.reports > 0;
    if (ai.enabled && !NO_AI && hasMaterial && (week.week === currentWeek || week.reports.length)) {
      const material = [
        `周区间：${week.start} ~ ${week.end}`,
        `已完成任务：${week.tasksDone.map((t) => t.text).slice(0, 10).join('；') || '无'}`,
        `未完成任务：${week.tasksPending.map((t) => t.text).slice(0, 8).join('；') || '无'}`,
        `项目迭代：${week.iterations.map((i) => `${i.project} ${i.title}`).slice(0, 8).join('；') || '无'}`,
        `会议：${week.meetings.map((m) => m.title).slice(0, 6).join('；') || '无'}`,
        `周报原文：${week.reports.map((r) => r.text).join(' ').slice(0, 1200) || '无'}`,
      ].join('\n');
      const raw = await ai.chat(
        [
          {
            role: 'system',
            content:
              '你是个人复盘助手。根据一周的工作材料用中文生成周复盘，输出 JSON：{"summary": "120字以内本周总结", "highlights": ["本周亮点1", "亮点2"], "nextWeek": ["下周计划1", "计划2"]}。只基于材料，不要编造。',
          },
          { role: 'user', content: material },
        ],
        { json: true, maxTokens: 600 },
      );
      const parsed = parseJsonLoose(raw);
      if (parsed?.summary) autoSummary = truncate(parsed.summary, 240);
      if (Array.isArray(parsed?.highlights) && parsed.highlights.length) {
        highlights = parsed.highlights.map((text) => truncate(text, 120)).slice(0, 5);
      }
      if (Array.isArray(parsed?.nextWeek) && parsed.nextWeek.length) {
        nextWeek = parsed.nextWeek.map((text) => truncate(text, 120)).slice(0, 5);
      }
    }

    result.push({
      week: week.week,
      range: `${week.start} ~ ${week.end}`,
      stats,
      autoSummary,
      highlights,
      nextWeek,
      report: week.reports[0] ? { title: week.reports[0].title, text: week.reports[0].text } : null,
    });
  }

  return { updatedAt: new Date().toISOString(), weeks: result };
}

/* ---------------- GitHub 活动 ---------------- */

function resolveGithubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    return (
      execSync('gh auth token', { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).toString().trim() || ''
    );
  } catch {
    return '';
  }
}

async function collectGithubActivity() {
  const githubConfigPath = path.join(ROOT, 'github.config.json');
  const githubConfig = readJson(githubConfigPath, {});
  const username = githubConfig.username;
  if (!username) return null;
  const token = resolveGithubToken();
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'luna-ai-studio-workbench' };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const response = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}/events/public?per_page=30`, {
      headers,
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`GitHub API ${response.status}`);
    const events = await response.json();
    const items = [];
    for (const event of events || []) {
      const repo = event.repo?.name || '';
      const base = { repo, date: event.created_at, url: `https://github.com/${repo}` };
      if (event.type === 'PushEvent') {
        const commits = event.payload?.commits || [];
        items.push({
          ...base,
          type: 'push',
          summary: `推送 ${commits.length || event.payload?.size || 0} 个提交${commits[0]?.message ? `：${truncate(commits[0].message, 60)}` : ''}`,
        });
      } else if (event.type === 'PullRequestEvent') {
        items.push({ ...base, type: 'pr', summary: `PR #${event.payload?.number} ${event.payload?.action || ''}：${truncate(event.payload?.pull_request?.title || '', 60)}` });
      } else if (event.type === 'IssuesEvent') {
        items.push({ ...base, type: 'issue', summary: `Issue #${event.payload?.issue?.number} ${event.payload?.action || ''}：${truncate(event.payload?.issue?.title || '', 60)}` });
      } else if (event.type === 'CreateEvent') {
        items.push({ ...base, type: 'create', summary: `创建 ${event.payload?.ref_type || '仓库'} ${event.payload?.ref || ''}`.trim() });
      } else if (event.type === 'ReleaseEvent') {
        items.push({ ...base, type: 'release', summary: `发布 ${event.payload?.release?.tag_name || ''}：${truncate(event.payload?.release?.name || '', 50)}` });
      }
    }
    return { updatedAt: new Date().toISOString(), items: items.slice(0, 12) };
  } catch (error) {
    console.warn(`${TAG} GitHub 活动获取失败：${error.message}，保留上一次结果`);
    return null;
  }
}

/* ---------------- 每日 AI 行业摘要 ---------------- */

function decodeXml(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function cleanHtml(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFeed(xml, feedName, limit = 4) {
  const items = [];
  const blocks = [...String(xml).matchAll(/<(item|entry)[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  for (const block of blocks.slice(0, limit)) {
    const title = cleanHtml(decodeXml((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '')).slice(0, 140);
    let link =
      (block.match(/<link[^>]*href="([^"]+)"/i) || [])[1] ||
      (block.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] ||
      '';
    link = decodeXml(link).trim();
    const descRaw =
      (block.match(/<(?:description|summary|content)[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i) || [])[1] || '';
    const summary = cleanHtml(decodeXml(descRaw)).slice(0, 160);
    if (title && /^https?:\/\//.test(link)) {
      items.push({ title, url: link, source: feedName, category: '社区动态', summary });
    }
  }
  return items;
}

async function fetchFeed(feed) {
  try {
    const response = await fetch(feed.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (luna-ai-studio digest)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return [];
    const xml = await response.text();
    return parseFeed(xml, feed.name);
  } catch {
    return [];
  }
}

async function buildDigest(config, ai) {
  const digestConfig = config.digest || {};
  const maxItems = digestConfig.maxItems || 8;
  const maxEntries = digestConfig.maxEntries || 14;
  const digestPath = path.join(DATA_DIR, 'digest.json');
  const existing = readJson(digestPath, { updatedAt: '', items: [] });

  const candidates = [];
  const seen = new Set();
  const pushCandidate = (item) => {
    if (!item.title || !item.url || seen.has(item.url)) return;
    seen.add(item.url);
    candidates.push(item);
  };

  const githubNews = readJson(path.join(ROOT, 'src', 'data', 'github-news.json'), { items: [] });
  for (const repo of (githubNews.items || []).slice(0, 5)) {
    pushCandidate({
      title: repo.fullName,
      url: repo.url,
      source: 'GitHub',
      category: repo.category || '开源项目',
      summary: truncate(repo.description || '', 140),
    });
  }

  for (const feed of digestConfig.feeds || []) {
    const feedItems = await fetchFeed(feed);
    for (const item of feedItems) pushCandidate(item);
  }

  const items = candidates.slice(0, maxItems);
  if (!items.length) {
    console.log(`${TAG} 未获取到今日 AI 资讯，保留上一次摘要`);
    return 0;
  }

  const categories = [...new Set(items.map((item) => item.category))];
  let overview = `今日共追踪 ${items.length} 条 AI 动态，覆盖 ${categories.join('、')} 等方向；热门项目包括 ${items
    .slice(0, 3)
    .map((item) => item.title)
    .join('、')}。`;
  let highlights = items.slice(0, 3).map((item) => `${item.category}：${item.title}`);

  if (ai.enabled && !NO_AI) {
    const lines = items
      .map((item, index) => `${index + 1}. [${item.category}] ${item.title} — ${item.summary || '无描述'}`)
      .join('\n');
    const raw = await ai.chat(
      [
        {
          role: 'system',
          content:
            '你是 AI 行业分析师。根据今日 AI 资讯条目，用中文输出 JSON：{"overview": "120字以内的今日行业概览", "highlights": ["要点1", "要点2", "要点3"]}。只基于条目内容，不要编造。',
        },
        { role: 'user', content: lines },
      ],
      { json: true, maxTokens: 600 },
    );
    const parsed = parseJsonLoose(raw);
    if (parsed?.overview) overview = truncate(parsed.overview, 260);
    if (Array.isArray(parsed?.highlights) && parsed.highlights.length) {
      highlights = parsed.highlights.map((text) => truncate(text, 120)).slice(0, 4);
    }
  }

  const date = todayShanghai();
  const entry = {
    date,
    title: `${date} AI 行业摘要`,
    overview,
    highlights,
    items,
  };
  const entries = [entry, ...(existing.items || []).filter((item) => item.date !== date)].slice(0, maxEntries);
  writeJson(digestPath, { updatedAt: new Date().toISOString(), items: entries });
  return items.length;
}

/* ---------------- 主流程 ---------------- */

async function main() {
  if (process.env.SKIP_WORKBENCH_SYNC === '1') {
    console.log(`${TAG} SKIP_WORKBENCH_SYNC=1，跳过工作台同步`);
    return;
  }
  const config = loadConfig();
  if (!config) {
    console.log(`${TAG} 未找到 workbench.config.json，跳过`);
    return;
  }
  const ai = createDeepSeek(ROOT);
  if (!ai.enabled) console.log(`${TAG} 未配置 DEEPSEEK_API_KEY，使用规则兜底生成摘要`);

  const vaultRoot = config.obsidian?.vault && fs.existsSync(config.obsidian.vault) ? config.obsidian.vault : null;
  if (!vaultRoot) console.log(`${TAG} Obsidian vault 不存在：${config.obsidian?.vault || '(未配置)'}，跳过 Obsidian 数据源`);

  // 只有存在本地私有数据源（Obsidian vault 或 private 目录）时才生成私有模块，
  // 这样在 GitHub Actions 等公开构建环境中不会生成任何私有页面
  const privateMode = Boolean(vaultRoot) || fs.existsSync(PRIVATE_DIR);
  let summary = '';

  if (privateMode) {
    fs.mkdirSync(INBOX_DIR, { recursive: true });
    const inboxReadme = path.join(INBOX_DIR, 'README.md');
    if (!fs.existsSync(inboxReadme)) fs.writeFileSync(inboxReadme, INBOX_README, 'utf8');

    // 1. 任务
    const tasks = collectTasks(config, vaultRoot);
    writeJson(path.join(PRIVATE_DIR, 'tasks.json'), tasks);

    // 2. 会议
    const meetings = await collectMeetings(config, vaultRoot, ai);
    writeJson(path.join(PRIVATE_DIR, 'meetings.json'), meetings);

    // 3. inbox（邮件 / 企微 / Cursor）
    const inbox = await collectInbox(ai);
    writeJson(path.join(PRIVATE_DIR, 'inbox.json'), inbox);

    // 4. 目标与收入
    const goals = parseGoalsAndIncome();
    writeJson(path.join(PRIVATE_DIR, 'goals.json'), goals);

    // 5. 周复盘
    const weekly = await collectWeekly(config, vaultRoot, tasks, meetings, ai);
    writeJson(path.join(PRIVATE_DIR, 'weekly.json'), weekly);

    summary =
      `任务 ${tasks.stats.total}（待办 ${tasks.stats.pending}），会议 ${meetings.items.length}，inbox ${inbox.items.length}，` +
      `目标 ${goals.goals.length}，收入记录 ${goals.income.records.length}，周复盘 ${weekly.weeks.length}，`;
  } else {
    console.log(`${TAG} 未检测到本地私有数据源（Obsidian vault / private 目录），跳过私有模块`);
  }

  // 6. GitHub 活动（公开）
  const activity = await collectGithubActivity();
  if (activity) writeJson(path.join(DATA_DIR, 'activity.json'), activity);
  else if (!fs.existsSync(path.join(DATA_DIR, 'activity.json'))) writeJson(path.join(DATA_DIR, 'activity.json'), { updatedAt: '', items: [] });

  // 7. 每日 AI 摘要（公开）
  const digestCount = await buildDigest(config, ai);
  if (!fs.existsSync(path.join(DATA_DIR, 'digest.json'))) writeJson(path.join(DATA_DIR, 'digest.json'), { updatedAt: '', items: [] });

  console.log(`${TAG} 同步完成：${summary}今日 AI 摘要 ${digestCount} 条`);
}

main();
