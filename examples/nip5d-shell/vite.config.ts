import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

// 本番は専用オリジン（https://nap.nosskey.app/、Cloudflare Pages）のルートに置く。
// レスポンスヘッダーは public/_headers（dist の直下にコピーされる）。
export default defineConfig({
  base: '/',
  build: {
    rollupOptions: {
      // 外側 shell（nosskey iframe を置く）と stage（napplet を置く）の 2 文書構成。
      // stage は `frame-src 'none'` を持つため別 HTML にする必要がある（README 参照）。
      input: {
        main: resolve(root, 'index.html'),
        stage: resolve(root, 'stage.html'),
      },
    },
  },
  server: {
    port: 5175,
    strictPort: true,
  },
  preview: {
    port: 5175,
    strictPort: true,
  },
});
