import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Used by `npm run studio:trial` only. The normal test run never calls Claude. */
export default defineConfig({
  root: app,
  resolve: { alias: { '@': path.join(app, 'src') } },
  test: { environment: 'jsdom', include: ['scripts/studio-trial.ts'], testTimeout: 1_800_000, hookTimeout: 60_000 },
} as Parameters<typeof defineConfig>[0]);
