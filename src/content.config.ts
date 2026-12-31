import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const kb = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/kb' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    category: z.string(),
    tags: z.array(z.string()).default([]),
    updatedAt: z.coerce.date(),
    draft: z.boolean().default(false),
  }),
});

const cases = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/cases' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    date: z.coerce.date(),
    role: z.string(),
    stack: z.array(z.string()).default([]),
    outcome: z.string(),
    tags: z.array(z.string()).default([]),
    featured: z.boolean().default(false),
    draft: z.boolean().default(false),
  }),
});

const projects = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/projects' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    role: z.string().default(''),
    period: z.string().default(''),
    status: z.enum(['进行中', '已上线', '持续迭代', '归档']).default('已上线'),
    stack: z.array(z.string()).default([]),
    highlights: z.array(z.string()).default([]),
    progress: z.number().min(0).max(100).optional(),
    links: z
      .object({
        demo: z.string().url().optional(),
        github: z.string().url().optional(),
      })
      .default({}),
    order: z.number().default(99),
    draft: z.boolean().default(false),
  }),
});

const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.coerce.date(),
    category: z.enum(['技术分析', '产品分析', '行业观察']),
    tags: z.array(z.string()).default([]),
    featured: z.boolean().default(false),
    draft: z.boolean().default(false),
  }),
});

const iterations = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/iterations' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    project: z.string(),
    projectHref: z.string().optional(),
    version: z.string().optional(),
    date: z.coerce.date(),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
  }),
});

export const collections = { kb, cases, projects, posts, iterations };
