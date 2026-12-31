import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// 部署到 GitHub Pages 个人主页仓库（Lunana-ck.github.io），访问地址为 https://lunana-ck.github.io
// 站内问答助手的本地代理服务（server/agent.mjs）默认监听 127.0.0.1:8787
export default defineConfig({
  site: 'https://lunana-ck.github.io',
  integrations: [sitemap()],
  vite: {
    server: {
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8787',
          changeOrigin: true,
        },
      },
    },
  },
});
