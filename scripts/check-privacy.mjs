// Privacy guard for the "everything local, no tracking" claim:
// fails CI if the frontend gains analytics/exfiltration primitives or a
// fetch/URL literal to a host outside the allowlist.
// Allowlisted external hosts: api.fxtwitter.com (X lookup fallback in
// src/lib/xDirect.ts) and github.com (source/release links, never fetched).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
const ALLOWED_HOSTS = new Set(['api.fxtwitter.com', 'github.com']);
const BANNED = [
  /google-analytics\.com|googletagmanager\.com|gtag\s*\(/i,
  /plausible|umami|posthog|matomo|clarity\.ms|hotjar|mixpanel|segment\.com|cloudflareinsights/i,
  /sendBeacon/,
  /new\s+WebSocket/,
  /new\s+EventSource/,
  /XMLHttpRequest/,
];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(name)) yield p;
  }
}

const violations = [];
let files = 0;
for (const file of walk(SRC)) {
  files++;
  const text = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);
  for (const pattern of BANNED) {
    if (pattern.test(text)) violations.push(`${rel}: banned pattern ${pattern}`);
  }
  for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    if (!ALLOWED_HOSTS.has(m[1].toLowerCase())) {
      violations.push(`${rel}: non-allowlisted external host ${m[1]}`);
    }
  }
}

if (violations.length) {
  console.error('privacy guard failed:\n' + violations.map((v) => `  - ${v}`).join('\n'));
  process.exit(1);
}
console.log(`privacy guard ok (${files} frontend files scanned)`);
