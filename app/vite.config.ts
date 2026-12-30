/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'node:url';
import { publicDataPath } from './scripts/public-data-path.mjs';

const appDirectory = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'copy-sql-wasm',
      buildStart() {
        const src = path.resolve(appDirectory, 'node_modules/sql.js/dist/sql-wasm.wasm');
        const destDir = path.resolve(appDirectory, 'public');
        const dest = path.resolve(destDir, 'sql-wasm.wasm');
        if (fs.existsSync(src) && !fs.existsSync(dest)) {
          fs.mkdirSync(destDir, { recursive: true });
          fs.copyFileSync(src, dest);
        }
      },
    },
    {
      // The job-match model's runtime, served from its package while developing. A real build
      // bundles its own copy, so the app carries it once.
      name: 'serve-ort-dev',
      configureServer(server) {
        const files: Record<string, string> = { 'ort-wasm-simd-threaded.jsep.wasm': 'application/wasm', 'ort-wasm-simd-threaded.jsep.mjs': 'text/javascript' };
        server.middlewares.use((req, res, next) => {
          const name = req.url?.startsWith('/ort/') ? req.url.slice(5).split('?')[0]! : '';
          if (!files[name]) { next(); return; }
          res.setHeader('Content-Type', files[name]!);
          fs.createReadStream(path.resolve(appDirectory, 'node_modules/onnxruntime-web/dist', name)).pipe(res);
        });
      },
    },
    {
      // Offline development: publish locally (uv run python -m poller.publish ... --out _site)
      // and run with VITE_FEED_URL=/data to sync from that site instead of GitHub Pages.
      name: 'serve-data',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith('/data/')) {
            const dataRoot = path.resolve(appDirectory, '..', '_site');
            const filePath = publicDataPath(dataRoot, req.url);
            const realRelative = filePath && fs.existsSync(filePath)
              ? path.relative(fs.realpathSync(dataRoot), fs.realpathSync(filePath)) : null;
            if (filePath && realRelative && !realRelative.startsWith('..') && !path.isAbsolute(realRelative)
              && fs.statSync(filePath).isFile()) {
              const ext = path.extname(filePath).toLowerCase();
              const contentType = ext === '.json' ? 'application/json' : 'text/plain';
              res.setHeader('Content-Type', contentType);
              res.setHeader('Access-Control-Allow-Origin', '*');
              fs.createReadStream(filePath).pipe(res);
              return;
            }
          }
          next();
        });
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(appDirectory, 'src'),
    },
  },
  server: {
    fs: {
      allow: ['..'],
    },
  },
  optimizeDeps: {
    include: ['sql.js'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
    alias: {
      '@tauri-apps/plugin-store': path.resolve(appDirectory, 'src/test-stubs/tauri-store.ts'),
      '@tauri-apps/plugin-shell': path.resolve(appDirectory, 'src/test-stubs/tauri-shell.ts'),
      '@tauri-apps/plugin-autostart': path.resolve(appDirectory, 'src/test-stubs/tauri-autostart.ts'),
    },
  },
});
