import fs from 'node:fs';
import path from 'node:path';

export const PRIVATE_WORKBENCH_DIR = path.join(process.cwd(), 'private', 'workbench');

export const WORKBENCH_SECTIONS: Record<string, { title: string; eyebrow: string; lead: string; description: string }> = {
  tasks: {
    title: '工作任务整理',
    eyebrow: 'Workbench — Tasks',
    lead: '自动汇总 Obsidian 日志、会议纪要与项目笔记里的待办事项，按未完成 / 已完成归类，明确下一步。',
    description: '工作任务整理：从 Obsidian 汇总的待办与已完成事项（仅本地可见）。',
  },
  meetings: {
    title: '会议纪要总结',
    eyebrow: 'Workbench — Meetings',
    lead: '汇总 Obsidian _Meetings 中的会议记录，提炼结论、要点与待办，配置 DeepSeek 后自动生成摘要。',
    description: '会议纪要总结（本地私有内容）。',
  },
  mail: {
    title: '邮件与即时消息总结',
    eyebrow: 'Workbench — Inbox',
    lead: '对投递到 inbox 的邮件、企微消息、Cursor 会话记录做摘要与待办提取，集中查看需要跟进的事项。',
    description: '邮件、企微与 Cursor 记录摘要（本地私有内容）。',
  },
  weekly: {
    title: '每周复盘',
    eyebrow: 'Workbench — Weekly Review',
    lead: '按周汇总任务完成情况、项目迭代、会议与周报，自动生成复盘草稿：本周亮点与下周计划。',
    description: '每周复盘：任务、迭代、会议与周报汇总（本地私有内容）。',
  },
  goals: {
    title: '个人目标与收入追踪',
    eyebrow: 'Workbench — Goals & Income',
    lead: '跟踪长期目标进度与收入情况，数据保存在本地 private 目录，不会提交到公开仓库。',
    description: '个人目标与收入追踪（本地私有内容）。',
  },
};

export function readPrivateWorkbench<T = any>(name: string): T | null {
  const file = path.join(PRIVATE_WORKBENCH_DIR, name);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
