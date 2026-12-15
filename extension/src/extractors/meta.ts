import { ExtractorError, type MediaItem } from '../lib/types';
import type { ExtractCtx } from '../lib/fetchers';

export interface TabCtx extends ExtractCtx {
  openTabExtract(url: string, file: string, globalName: string): Promise<unknown>;
}

function asItems(v: unknown): MediaItem[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (x): x is MediaItem =>
      !!x && typeof x === 'object' && typeof (x as MediaItem).url === 'string' && (x as MediaItem).url.startsWith('http'),
  );
}

export async function extractMeta(ctx: TabCtx, url: string, site: string): Promise<MediaItem[]> {
  const reelish = site === 'instagram' && /(?:\/reel\/|\/reels\/|\/tv\/)/.test(url);
  const raw = await ctx.openTabExtract(url, 'mainworld/meta.js', '__mxMeta');
  const items = asItems(raw);
  if (!items.length) {
    // Nothing readable in the page: either the post needs a logged-in
    // session or the site changed its page — say both, don't assert login.
    throw new ExtractorError(
      'extractor_broken',
      "Couldn't read media from this post. It may need a logged-in session (open it logged in in this browser), or the site may have changed its pages.",
    );
  }
  if (reelish && !items.some((i) => i.kind === 'video')) {
    throw new ExtractorError('no_video_stream', 'This link only contains pictures — there was no video to download.');
  }
  return items;
}

export async function extractTiktok(ctx: TabCtx, url: string): Promise<MediaItem[]> {
  const raw = await ctx.openTabExtract(url, 'mainworld/tiktok.js', '__mxTiktok');
  const items = asItems(raw);
  if (!items.length) {
    throw new ExtractorError('extractor_broken', "The extractor couldn't read this post — the site may have changed. Try again later.");
  }
  return items;
}
