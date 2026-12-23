import { ExtractorError, type MediaItem } from './types.ts';

// Shared background-side helpers. Everything here runs in the extension
// service worker / event page, where host_permissions bypass CORS and
// credentials:'include' attaches the visitor's own logged-in cookies.

export interface ExtractCtx {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export async function fetchJson(ctx: ExtractCtx, url: string, creds = true): Promise<unknown> {
  const res = await ctx.fetch(url, {
    credentials: creds ? 'include' : 'omit',
    headers: { accept: 'application/json' },
  });
  if (res.status === 401 || res.status === 403) {
    throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
  }
  if (!res.ok) {
    throw new ExtractorError('private_or_unavailable', 'This post is private, deleted, or unavailable in this region.');
  }
  return res.json();
}

export async function fetchText(ctx: ExtractCtx, url: string, creds = true): Promise<string> {
  const res = await ctx.fetch(url, { credentials: creds ? 'include' : 'omit' });
  if (res.status === 401 || res.status === 403) {
    throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
  }
  if (!res.ok) {
    throw new ExtractorError('private_or_unavailable', 'This post is private, deleted, or unavailable in this region.');
  }
  return res.text();
}

export function tweetIdFromUrl(rawUrl: string): string | null {
  try {
    const m = new URL(rawUrl).pathname.match(/\/status\/(\d+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function pixivIdFromUrl(rawUrl: string): string | null {
  const m = rawUrl.match(/\/artworks\/(\d+)/) ?? rawUrl.match(/[?&]illust_id=(\d+)/);
  return m ? m[1] : null;
}

export function needItems(items: MediaItem[], code = 'extractor_broken'): MediaItem[] {
  if (!items.length) {
    throw new ExtractorError(
      code === 'login_required' ? 'login_required' : 'extractor_broken',
      code === 'login_required'
        ? 'This post needs a logged-in session. Open the post logged in in this browser and try again.'
        : "The extractor couldn't read this post — the site may have changed. Try again later.",
    );
  }
  return items;
}
