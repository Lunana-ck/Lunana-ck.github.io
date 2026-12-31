export const site = {
  name: 'LUNA AI Studio',
  tagline: '把 AI 的思考、实践与作品，沉淀成一座可被看见的观测站。',
  description:
    'LUNA AI Studio 是 LUNA 的个人 AI 平台：AI 知识库、技术研究与实战案例、个人作品集，以及持续更新的技术与产品分析。',
  author: 'LUNA',
  email: 'hello@luna-ai.studio',
  social: [
    { label: 'GitHub', href: 'https://github.com/' },
    { label: 'RSS 订阅', href: '/rss.xml' },
    { label: '邮件联系', href: 'mailto:hello@luna-ai.studio' },
  ],
  nav: [
    { label: '首页', short: '首页', href: '/' },
    { label: '工作台', short: '工作台', href: '/workbench/' },
    { label: '知识库', short: '知识库', href: '/kb/' },
    { label: '技术研究与实战案例', short: '实战案例', href: '/cases/' },
    { label: '个人作品集', short: '作品集', href: '/portfolio/' },
    { label: '持续迭代的项目', short: '持续迭代', href: '/iterations/' },
    { label: 'GitHub 技术资讯', short: '技术资讯', href: '/news/' },
    { label: '技术与产品分析', short: '分析文章', href: '/blog/' },
    { label: '关于我', short: '关于我', href: '/about/' },
  ],
};

export function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

/** 粗略估算中文阅读时长（分钟）：中文 400 字/分钟，英文 200 词/分钟 */
export function readingTime(body = ''): number {
  const cjk = (body.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (body.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.max(1, Math.round(cjk / 400 + latin / 200));
}

export function tagSlug(tag: string): string {
  return tag
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[/\\?#%]/g, '');
}

export function tagHref(tag: string): string {
  return `/tags/${encodeURIComponent(tagSlug(tag))}/`;
}
