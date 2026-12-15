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

function resolveBase(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('server');
    if (q) {
      const u = new URL(q.startsWith('http') ? q : `https://${q}`);
      localStorage.setItem('mx-server', u.origin);
      return u.origin;
    }
    const saved = localStorage.getItem('mx-server');
    if (saved) return saved.replace(/\/$/, '');
  } catch {
    // non-browser context (tests) — fall through to build-time env
  }
  const env = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_EXTRACTOR_URL;
  return env?.replace(/\/$/, '') ?? '';
}

const BASE = resolveBase();
export const extractorConfigured = Boolean(BASE);

/** Persist a server override (takes effect on next page load). */
export function setServerOverride(url: string): void {
  try {
    if (url) localStorage.setItem('mx-server', url.replace(/\/$/, ''));
    else localStorage.removeItem('mx-server');
  } catch {
    // storage unavailable — ignore
  }
}

export const ERROR_MESSAGES: Record<string, string> = {
  login_required: 'This post needs a logged-in session. Use "Log in with browser" above and try again.',
  cookies_invalid: 'Your browser login session was rejected or has expired. Log in again.',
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
  browser_login_unavailable: 'Browser login requires the extractor running natively on your own computer (not Docker). For private posts in Docker, install the browser extension instead.',
  unsupported: 'This downloader is not available in this setup yet.',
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
    // Server messages are curated and more specific than the client map
    // (e.g. daily limit vs "wait a minute") — prefer them when present.
    throw new Error(data.message ?? ERROR_MESSAGES[data.code ?? ''] ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export async function createJob(
  site: SiteId,
  format: DownloadConfig['format'],
  url: string,
  authSessionId?: string,
): Promise<string> {
  const body = await apiJson<{ jobId: string }>('/jobs', {
    method: 'POST',
    body: JSON.stringify({
      site, url, format,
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
