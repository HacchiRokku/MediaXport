import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// In dev, mount the same Vercel Function handler at /api/fetch so
// `npm run dev` exercises the real proxy code path (api/fetch.ts is the
// production entry on Vercel). Preview/production use the Function itself.
const localFetchProxy = {
  name: 'local-fetch-proxy',
  configureServer(server: import('vite').ViteDevServer) {
    server.middlewares.use('/api/fetch', async (req, res) => {
      try {
        const mod = (await server.ssrLoadModule('/api/fetch.js')) as {
          default: (req: unknown, res: unknown) => Promise<void>;
        };
        await mod.default(req, res);
      } catch (e) {
        console.error('[local-fetch-proxy]', e);
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Local proxy failed to load' }));
        }
      }
    });
  },
};

// In dev, serve the copied WASM engines (/ffmpeg/*, /gs/*) as plain static
// files. Without this, Vite tries to transform dynamic import()s of public
// .js files (e.g. the ffmpeg worker importing its core) and errors out.
// Production/preview serve public/ statically, so this is dev-only.
const ENGINE_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};
const engineStatic = {
  name: 'engine-static',
  configureServer(server: import('vite').ViteDevServer) {
    const root = join(process.cwd(), 'public');
    server.middlewares.use((req, res, next) => {
      const raw = req.url ?? '';
      if (!raw.startsWith('/ffmpeg/') && !raw.startsWith('/gs/')) return next();
      const pathname = decodeURIComponent(raw.split('?')[0]);
      const file = join(root, pathname);
      if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) return next();
      const ext = pathname.slice(pathname.lastIndexOf('.'));
      res.writeHead(200, {
        'content-type': ENGINE_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      createReadStream(file).pipe(res);
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), localFetchProxy, engineStatic],
});
