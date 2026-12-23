// Build the mediaxport extension into dist-ext/<target>/ for:
//   chrome-store, chrome-full, firefox-store, firefox-full
// Store builds exclude YouTube (host permissions filtered, __MX_YOUTUBE__=false);
// full builds include the (currently stubbed) YouTube extractor entry point.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extDir = join(root, 'extension');
const outRoot = join(root, 'dist-ext');

const base = JSON.parse(readFileSync(join(extDir, 'manifest.base.json'), 'utf8'));
const overlays = {
  chrome: JSON.parse(readFileSync(join(extDir, 'manifest.chrome.json'), 'utf8')),
  firefox: JSON.parse(readFileSync(join(extDir, 'manifest.firefox.json'), 'utf8')),
};

const targets = [
  { name: 'chrome-store', browser: 'chrome', store: true },
  { name: 'chrome-full', browser: 'chrome', store: false },
  { name: 'firefox-store', browser: 'firefox', store: true },
  { name: 'firefox-full', browser: 'firefox', store: false },
];

async function buildEntry(entry, outfile, define) {
  await esbuild.build({
    entryPoints: [join(extDir, entry)],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    define,
    logLevel: 'warning',
  });
}

rmSync(outRoot, { recursive: true, force: true });

for (const t of targets) {
  const dist = join(outRoot, t.name);
  mkdirSync(join(dist, 'mainworld'), { recursive: true });
  mkdirSync(join(dist, 'rules'), { recursive: true });
  mkdirSync(join(dist, 'icons'), { recursive: true });
  const define = {
    __MX_YOUTUBE__: JSON.stringify(!t.store),
    __MX_BUILD__: JSON.stringify(t.store ? 'store' : 'full'),
  };
  await buildEntry('src/background.ts', join(dist, 'background.js'), define);
  // FFmpeg host for Reddit DASH/HLS muxing: Chrome offscreen document
  // (Firefox uses the same runner inline in its background page).
  await buildEntry('src/offscreen.ts', join(dist, 'offscreen.js'), define);
  cpSync(join(extDir, 'offscreen.html'), join(dist, 'offscreen.html'));
  mkdirSync(join(dist, 'ffmpeg'), { recursive: true });
  for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
    cpSync(join(root, 'node_modules/@project516/ffmpeg-wasm-core/dist/esm', f), join(dist, 'ffmpeg', f));
  }
  for (const f of ['worker.js', 'const.js', 'errors.js']) {
    cpSync(join(root, 'node_modules/@ffmpeg/ffmpeg/dist/esm', f), join(dist, 'ffmpeg', f));
  }
  await buildEntry('src/bridge.content.ts', join(dist, 'bridge.js'), define);
  await buildEntry('src/mainworld/meta.ts', join(dist, 'mainworld', 'meta.js'), define);
  await buildEntry('src/mainworld/tiktok.ts', join(dist, 'mainworld', 'tiktok.js'), define);
  await buildEntry('src/mainworld/x.ts', join(dist, 'mainworld', 'x.js'), define);

  const manifest = { ...structuredClone(base), ...structuredClone(overlays[t.browser]) };
  if (t.store) {
    manifest.host_permissions = manifest.host_permissions.filter(
      (h) => !/youtube|googlevideo|googleusercontent/.test(h),
    );
  }
  writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  cpSync(join(extDir, 'rules', 'dnr.json'), join(dist, 'rules', 'dnr.json'));
  cpSync(join(extDir, 'icons', 'icon128.png'), join(dist, 'icons', 'icon128.png'));

  const zipPath = join(outRoot, `${t.name}.zip`);
  try {
    execFileSync('zip', ['-qr', zipPath, '.'], { cwd: dist });
  } catch {
    console.warn(`build-extension: zip unavailable for ${t.name} (folder still built)`);
  }
  const size = (p) => (existsSync(p) ? statSync(p).size : 0);
  console.log(
    `${t.name}: background=${size(join(dist, 'background.js'))}B bridge=${size(join(dist, 'bridge.js'))}B` +
    ` zip=${size(zipPath)}B`,
  );
}
console.log('build-extension: done ->', outRoot);
