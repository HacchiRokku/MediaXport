// Per-IP sliding-window limiter for the fetch proxy. In-memory only:
// serverless instances each keep their own table, so this blunts abuse
// rather than guaranteeing a global cap. shortcut: per-instance state,
// upgrade: shared store (Upstash/Redis) when abuse is observed.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;
const hits = new Map();

export function rateLimitOk(key, now = Date.now()) {
  const cutoff = now - WINDOW_MS;
  const list = (hits.get(key) ?? []).filter((t) => t > cutoff);
  if (list.length >= MAX_PER_WINDOW) {
    hits.set(key, list);
    return false;
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.length || v[v.length - 1] <= cutoff) hits.delete(k);
  }
  return true;
}

export function clientIp(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress ?? 'unknown';
}
