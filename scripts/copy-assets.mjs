// Copy the ffmpeg core + Ghostscript wasm from node_modules into public/
// so the built site is fully self-hosted (no CDN fetches for engines).
// Runs automatically as part of `npm run dev` and `npm run build`.
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jobs = [
  // Project516 core (full preset, single-thread): same createFFmpegCore ESM
  // shape as @ffmpeg/core but built with libdav1d so AV1-in-WebM decodes.
  // The official @ffmpeg/core 0.12.10 (ST and MT) has no AV1 software decoder.
  ['node_modules/@project516/ffmpeg-wasm-core/dist/esm/ffmpeg-core.js', 'public/ffmpeg/ffmpeg-core.js'],
  ['node_modules/@project516/ffmpeg-wasm-core/dist/esm/ffmpeg-core.wasm', 'public/ffmpeg/ffmpeg-core.wasm'],
  ['node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js', 'public/ffmpeg/worker.js'],
  ['node_modules/@ffmpeg/ffmpeg/dist/esm/const.js', 'public/ffmpeg/const.js'],
  ['node_modules/@ffmpeg/ffmpeg/dist/esm/errors.js', 'public/ffmpeg/errors.js'],
  // AGPL license texts ship alongside the binaries they cover.
  ['node_modules/@project516/ffmpeg-wasm-core/LICENSE', 'public/ffmpeg/LICENSE'],
  ['node_modules/@project516/ffmpeg-wasm-core/NOTICE', 'public/ffmpeg/NOTICE'],
];

// Clean output dirs first so removed/renamed engine files never linger.
rmSync(join(root, 'public/ffmpeg'), { recursive: true, force: true });
rmSync(join(root, 'public/gs'), { recursive: true, force: true });

for (const [src, dest] of jobs) {
  const s = join(root, src);
  const d = join(root, dest);
  if (!existsSync(s)) {
    console.error(`copy-assets: missing ${src} — run npm install first`);
    process.exit(1);
  }
  mkdirSync(dirname(d), { recursive: true });
  cpSync(s, d);
  console.log(`copy-assets: ${dest} (${(statSync(d).size / 1024).toFixed(0)} KB)`);
}

// Ghostscript: copy the whole dist (wrapper JS + glue + wasm) so the browser
// loads /gs/index.js directly. Importing the npm package instead would make
// Vite bundle a second copy of the 17 MB wasm into dist/assets.
const gsDist = join(root, 'node_modules/@wasmedia/wghostscript/dist');
if (!existsSync(join(gsDist, 'index.js'))) {
  console.error('copy-assets: missing node_modules/@wasmedia/wghostscript/dist — run npm install first');
  process.exit(1);
}
cpSync(gsDist, join(root, 'public/gs'), {
  recursive: true,
  filter: (src) => !src.endsWith('.map') && !src.endsWith('.d.ts'),
});
cpSync(join(root, 'node_modules/@wasmedia/wghostscript/LICENSE'), join(root, 'public/gs/LICENSE'));
console.log('copy-assets: public/gs/ (wghostscript wrapper + wasm)');
