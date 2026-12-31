import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vite';

const root = path.resolve(import.meta.dirname, 'Frontend');
const hmr = process.env.DISABLE_HMR !== 'true' && !process.env.K_SERVICE;
const hosts = new Set(['localhost', '127.0.0.1', '.run.app', '.proxy.googlers.com']);
for (const h of (process.env.NG_ALLOWED_HOSTS || '').split(',')) if (h.trim()) hosts.add(h.trim());
if (process.env.APP_URL) {
  try { hosts.add(new URL(process.env.APP_URL).hostname); } catch { /* Ignore malformed optional URL. */ }
}

// All artwork is packaged in Frontend/public. Server configuration stays outside the web root.
export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': root } },
  build: { outDir: path.resolve(import.meta.dirname, 'dist/client'), emptyOutDir: true },
  server: {
    hmr,
    watch: hmr ? {} : null,
    allowedHosts: [...hosts],
    fs: { allow: [root, path.resolve(import.meta.dirname, 'Other_Files/shared'), path.resolve(import.meta.dirname, 'node_modules')] },
  },
});
