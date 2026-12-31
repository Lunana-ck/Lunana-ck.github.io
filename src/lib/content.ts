import { getCollection, type CollectionEntry } from 'astro:content';
import { tagSlug } from './site';

export type Post = CollectionEntry<'posts'>;
export type CaseEntry = CollectionEntry<'cases'>;
export type Project = CollectionEntry<'projects'>;
export type KbEntry = CollectionEntry<'kb'>;
export type Iteration = CollectionEntry<'iterations'>;

export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection('posts', ({ data }) => !data.draft);
  return posts.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

export async function getCases(): Promise<CaseEntry[]> {
  const cases = await getCollection('cases', ({ data }) => !data.draft);
  return cases.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export async function getProjects(): Promise<Project[]> {
  const projects = await getCollection('projects', ({ data }) => !data.draft);
  return projects.sort((a, b) => a.data.order - b.data.order);
}

export async function getKb(): Promise<KbEntry[]> {
  const kb = await getCollection('kb', ({ data }) => !data.draft);
  return kb.sort((a, b) => b.data.updatedAt.valueOf() - a.data.updatedAt.valueOf());
}

export async function getIterations(): Promise<Iteration[]> {
  const iterations = await getCollection('iterations', ({ data }) => !data.draft);
  return iterations.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

export interface TagSummary {
  name: string;
  slug: string;
  count: number;
}

export function collectTags(items: { data: { tags?: string[] } }[]): TagSummary[] {
  const map = new Map<string, TagSummary>();
  for (const item of items) {
    for (const tag of item.data.tags ?? []) {
      const slug = tagSlug(tag);
      const existing = map.get(slug);
      if (existing) existing.count += 1;
      else map.set(slug, { name: tag, slug, count: 1 });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

export interface KbCategory {
  name: string;
  count: number;
  entries: KbEntry[];
}

export function groupKbByCategory(entries: KbEntry[]): KbCategory[] {
  const map = new Map<string, KbEntry[]>();
  for (const entry of entries) {
    const list = map.get(entry.data.category);
    if (list) list.push(entry);
    else map.set(entry.data.category, [entry]);
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, count: list.length, entries: list }))
    .sort((a, b) => b.count - a.count);
}
