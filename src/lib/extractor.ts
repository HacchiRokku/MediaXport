export type SiteId =
  | 'youtube'
  | 'facebook'
  | 'instagram'
  | 'twitter'
  | 'reddit'
  | 'threads'
  | 'tiktok'
  | 'pixiv';

export interface DownloadConfig {
  site: SiteId;
  hosts: string[];
  format: 'mp4' | 'mp3' | 'media';
  cookies?: 'optional' | 'recommended' | 'required';
  cookieDomains?: string[];
  help: string;
  beta?: boolean;
}

export interface JobFile {
  name: string;
  size: number;
  kind: string;
  mime: string;
}

export interface JobStatus {
  status: 'queued' | 'running' | 'done' | 'error';
  progress: number | null;
  error: { code: string; message: string } | null;
  files: JobFile[];
}

const BASE = (import.meta.env.VITE_EXTRACTOR_URL as string | undefined)?.replace(/\/$/, '');
export const extractorConfigured = Boolean(BASE);

export const ERROR_MESSAGES: Record<string, string> = {
  login_required: 'This post needs a logged-in session. Paste cookies.txt from your browser below and try again.',
  cookies_invalid: 'Cookies expired or invalid. Re-export cookies.txt from your browser and paste it again.',
  private_or_unavailable: 'This post is private, deleted, or unavailable in this region.',
  age_restricted: 'Age-restricted — cookies from an account allowed to view it are required.',
  rate_limited: 'Too many requests — wait a minute and retry.',
  file_too_large: 'A file exceeded the 500 MB limit.',
  job_too_large: 'This download exceeded the 1 GB limit.',
  too_many_files: 'This post has too many media items.',
  timeout: 'Extraction took too long; try a shorter video.',
  extractor_broken: 'The extractor couldn\'t read this post — the site may have changed. Try again later.',
  site_disabled: 'This downloader is temporarily unavailable.',
  disabled: 'Downloads are temporarily unavailable.',
  not_found: 'This download expired (files are kept for 30 minutes). Run it again.',
  internal: 'Server error. Try again.',
  no_video_stream: 'This link only contains audio — there was no video to download.',
  incompatible_codec: 'The source only offers VP9/AV1 video, which most MP4 players can\'t play. Try the original WebM or a different link.',
  manifest_not_media: 'The source returned a streaming playlist (.m3u8), not a video file.',
  empty_output: 'The extractor produced an empty file.',
  output_not_media: 'The extractor produced a file that isn\'t playable media.',
  transcode_failed: 'The source video couldn\'t be converted to a playable MP4.',
  auth_session_expired: 'Your browser login expired. Log in again.',
  browser_login_unavailable: 'Browser login requires the extractor running natively on your own computer (not Docker). Use cookies.txt instead.',
};

export function validateSiteUrl(raw: string, hosts: string[], siteLabel: string): string {
  let text = raw.trim();
  if (!text) throw new Error('Paste a link first.');
  if (!text.includes('://')) text = 'https://' + text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('That doesn\'t look like a valid link.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http/https links are supported.');
  }
  const host = url.hostname.toLowerCase();
  const ok = hosts.some((h) => host === h || host.endsWith('.' + h));
  if (!ok) {
    throw new Error(`That link isn't a ${siteLabel} link — this tool only accepts ${hosts[0]} links.`);
  }
  return url.href;
}

export interface CookieSummary {
  count: number;
  domains: string[];
}

export function parseCookies(text: string, expectedDomains: string[]): CookieSummary {
  const rows: string[][] = [];
  if (text.trim().length > 256 * 1024) throw new Error('Cookie file is too large.');
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if (line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    rows.push(parts);
  }
  if (!rows.length) {
    throw new Error('No valid cookie lines found. Export cookies.txt (Netscape format) and paste its contents.');
  }
  if (rows.length > 500) throw new Error('Too many cookies in the pasted file.');
  const domains = [...new Set(rows.map((r) => r[0].replace(/^\./, '').toLowerCase()))];
  const matches = domains.some((d) => expectedDomains.some((e) => d === e || d.endsWith('.' + e)));
  if (!matches) {
    throw new Error('None of the pasted cookies appear to belong to this site. Export cookies from the site\'s domain.');
  }
  return { count: rows.length, domains: domains.slice(0, 4) };
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new Error('Could not reach the extractor server. Is it running (local Docker/tunnel)?');
  }
  const data = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
  if (!res.ok) {
    throw new Error(ERROR_MESSAGES[data.code ?? ''] ?? data.message ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export async function createJob(
  site: SiteId,
  format: DownloadConfig['format'],
  url: string,
  cookies: string,
  authSessionId?: string,
): Promise<string> {
  const body = await apiJson<{ jobId: string }>('/jobs', {
    method: 'POST',
    body: JSON.stringify({
      site, url, format,
      cookies: authSessionId ? '' : cookies,
      ...(authSessionId ? { authSessionId } : {}),
    }),
  });
  return body.jobId;
}

export function pollJob(jobId: string): Promise<JobStatus> {
  return apiJson<JobStatus>(`/jobs/${jobId}`);
}

export function jobFileUrl(jobId: string, name: string): string {
  return `${BASE}/jobs/${jobId}/files/${encodeURIComponent(name)}`;
}

export function jobArchiveUrl(jobId: string): string {
  return `${BASE}/jobs/${jobId}/archive`;
}

export function deleteJob(jobId: string, keepalive = false): void {
  void fetch(`${BASE}/jobs/${jobId}`, { method: 'DELETE', keepalive }).catch(() => {});
}

export interface BrowserLoginStart {
  authSessionId: string;
  loginUrl: string;
  expiresAt: number;
}

export function startBrowserLogin(site: SiteId): Promise<BrowserLoginStart> {
  return apiJson<BrowserLoginStart>('/auth/browser', {
    method: 'POST',
    body: JSON.stringify({ site }),
  });
}

export function pollBrowserLogin(authId: string): Promise<{ site: string; status: string }> {
  return apiJson<{ site: string; status: string }>(`/auth/${authId}/status`);
}

export function forgetBrowserLogin(authId: string, keepalive = false): void {
  void fetch(`${BASE}/auth/${authId}`, { method: 'DELETE', keepalive }).catch(() => {});
}

export async function probeBrowserLogin(): Promise<boolean> {
  if (!BASE) return false;
  try {
    const res = await fetch(`${BASE}/health`);
    if (!res.ok) return false;
    const data = (await res.json()) as { browserLogin?: boolean; versions?: { browserLogin?: boolean } };
    return data.browserLogin === true || data.versions?.browserLogin === true;
  } catch {
    return false;
  }
}
