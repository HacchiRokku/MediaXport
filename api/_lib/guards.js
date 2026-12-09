// SSRF guards for the link-download proxy. Launch blockers, not hardening:
// the proxy fetches arbitrary user-supplied URLs, so every hop is validated
// against DNS resolution and non-public IP ranges before any fetch runs.
//
// shortcut: hostname is validated against its resolved IPs, then fetch()
// re-resolves it (DNS-rebinding TOCTOU residual). Upgrade path: IP-pinned
// dispatcher that connects to the validated address with correct SNI/Host.
import dns from 'node:dns/promises';
import net from 'node:net';

function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = (n << 8) | v;
  }
  return n >>> 0;
}

const BLOCKED_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4],
  ['240.0.0.0', 4], ['255.255.255.255', 32],
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0]);

function expandIpv6(ip) {
  let s = ip.toLowerCase().split('%')[0];
  if (s.includes('.')) {
    const idx = s.lastIndexOf(':');
    const v4 = ipv4ToInt(s.slice(idx + 1));
    if (v4 === null) return null;
    s = `${s.slice(0, idx)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (left.length + right.length > 8) return null;
  const parts = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  const nums = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

function ipv4BlockedInt(n) {
  return BLOCKED_V4.some(([base, mask]) => (n & mask) === (base & mask));
}

export function isBlockedIp(ip) {
  if (typeof ip !== 'string' || !ip) return true;
  const clean = ip.replace(/^\[|\]$/g, '');
  if (clean.includes(':')) {
    const h = expandIpv6(clean);
    if (!h) return true;
    if (h.every((x) => x === 0)) return true; // ::
    if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0] & 0xff00) === 0xff00) return true; // multicast
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // documentation
    // IPv4-mapped ::ffff:a.b.c.d and NAT64 64:ff9b::/96 embed an IPv4 in the low 32 bits.
    const mapped = h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff;
    const nat64 = h[0] === 0x0064 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0);
    if (mapped || nat64) return ipv4BlockedInt(((h[6] << 16) | h[7]) >>> 0);
    return false;
  }
  const n = ipv4ToInt(clean);
  return n === null ? true : ipv4BlockedInt(n);
}

const BLOCKED_HOSTS = ['localhost', 'metadata.google.internal'];

export async function validateUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http/https URLs are allowed');
  }
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
  const defaultPort = url.protocol === 'https:' ? '443' : '80';
  if (url.port && url.port !== defaultPort) throw new Error('Custom ports are not allowed');

  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (
    BLOCKED_HOSTS.includes(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('That host is not allowed');
  }

  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) throw new Error('That address is not public');
    return url;
  }

  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('Could not resolve that host');
  }
  if (!addresses.length) throw new Error('Could not resolve that host');
  if (addresses.some((a) => isBlockedIp(a.address))) {
    throw new Error('That host resolves to a non-public address');
  }
  return url;
}
