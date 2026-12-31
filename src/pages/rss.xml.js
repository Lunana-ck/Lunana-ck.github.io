import rss from '@astrojs/rss';
import { getPosts } from '../lib/content';
import { site } from '../lib/site';

export async function GET(context) {
  const posts = await getPosts();
  return rss({
    title: `${site.name} · 技术与产品分析`,
    description: site.description,
    site: context.site,
    items: posts.map((post) => ({
      title: post.data.title,
      pubDate: post.data.pubDate,
      description: post.data.description,
      link: `/blog/${post.id}/`,
    })),
  });
}
