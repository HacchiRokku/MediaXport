// Phase A link-download proxy: stream a remote file to the user.
// Never stores bodies, never logs URLs/bodies. SSRF guards are in
// ./_lib/guards.js and re-run on every redirect hop (see plan §5).
import { validateUrl } from './_lib/guards.js';
import { rateLimitOk, clientIp } from './_lib/ratelimit.js';

const MAX_BYTES = 100 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body) return JSON.parse(req.body);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function filenameFromUrl(url) {
  const base = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
  const clean = base.replace(/[\\/:*?"<>|]+/g, '_').trim();
  return clean && clean !== '.' ? clean : 'download';
}

export async function handler(req, res) {
  if (process.env.DISABLE_FETCH_PROXY === '1') {
    return sendJson(res, 503, { error: 'Link download is temporarily disabled' });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  if (!rateLimitOk(clientIp(req))) {
    return sendJson(res, 429, { error: 'Too many requests — wait a moment and retry' });
  }

  let target;
  try {
    const body = await readBody(req);
    target = await validateUrl(body?.url ?? '');
  } catch (e) {
    return sendJson(res, 400, { error: e.message || 'Invalid URL' });
  }

  let upstream;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      upstream = await fetch(target, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'user-agent': 'mediaxport/0.1 (direct-file-fetch)' },
      });
      if (![301, 302, 303, 307, 308].includes(upstream.status)) break;
      const location = upstream.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        return sendJson(res, 502, { error: 'Too many redirects' });
      }
      target = await validateUrl(new URL(location, target).href);
    }
  } catch (e) {
    const msg = e?.name === 'TimeoutError' ? 'The remote site took too long' : 'Could not fetch that URL';
    return sendJson(res, 502, { error: msg });
  }

  if (!upstream.ok) {
    return sendJson(res, 502, { error: `Remote site returned ${upstream.status}` });
  }
  const declared = Number(upstream.headers.get('content-length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    return sendJson(res, 413, { error: 'File is larger than the 100 MB proxy limit' });
  }

  const headers = {
    'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
    'content-disposition': `attachment; filename="${filenameFromUrl(target)}"`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  if (Number.isFinite(declared)) headers['content-length'] = String(declared);
  res.writeHead(200, headers);

  try {
    let sent = 0;
    for await (const chunk of upstream.body) {
      sent += chunk.length;
      if (sent > MAX_BYTES) {
        res.destroy();
        return;
      }
      res.write(Buffer.from(chunk));
    }
    res.end();
  } catch {
    res.destroy();
  }
}

export default handler;
