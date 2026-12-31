---
title: "LUNA AI Studio · 个人 AI 知识平台"
summary: "专属于个人的 AI 平台：知识库、实战案例、作品集与分析文章的统一阵地，同时为对外推广做好 SEO 与内容结构准备。"
role: "产品设计 / 前端开发"
period: "2026.12 — 至今"
status: 进行中
stack: [Astro, TypeScript, Markdown, CSS]
highlights:
  - "五大板块统一信息架构：知识库、实战案例、作品集、分析文章、关于我"
  - "Content Collections + Zod 校验，Markdown 写作即发布"
  - "深空观测站视觉主题，支持深浅色切换与响应式布局"
  - "内置 sitemap 与 RSS，为后续对外推广打基础"
links:
  github: "https://github.com/luna-ai-studio/luna-ai-studio"
order: 1
---

## 为什么做这个平台

知识、案例和作品散落在不同工具里，既难以检索，也很难向别人完整地展示自己。我希望有一个专属于自己的阵地：内容由自己掌控，结构为长期积累而设计，同时具备对外推广的基础能力。

## 设计取舍

- **静态优先**：使用 Astro 静态输出，零前端框架运行时，首屏快、SEO 友好，部署成本几乎为零；
- **内容即文件**：所有内容用 Markdown 维护，通过 Content Collections 与 Zod 在构建时校验字段，写作体验和类型安全兼得；
- **视觉有辨识度**：以「深空观测站」为视觉概念，深色为默认主题，月相与极光意象呼应 LUNA 品牌；
- **为推广留好接口**：内置 meta / Open Graph、sitemap 与 RSS，后续可以平滑迁移到 Vercel、Cloudflare Pages 或 GitHub Pages。

## 后续规划

1. 接入站内全文搜索，支持中英文分词；
2. 增加基于知识库的 AI 问答助手（RAG）；
3. 持续补充内容，形成稳定的更新节奏。
