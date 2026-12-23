import { redditPostMedia } from '../lib/parsers.ts';
import { ExtractorError, sanitizeFilename, type MediaItem } from '../lib/types.ts';
import { fetchJson, type ExtractCtx } from '../lib/fetchers.ts';

export async function extractReddit(ctx: ExtractCtx, url: string): Promise<MediaItem[]> {
  const u = new URL(url);
  // Direct image file on the CDN host: the file itself is the item.
  if (u.hostname === 'i.redd.it' && /\.(jpe?g|png|gif|webp)$/i.test(u.pathname)) {
    const base = u.pathname.split('/').pop() ?? 'image.jpg';
    return [{ url: u.href, filename: sanitizeFilename(`reddit_${base}`), kind: 'image' }];
  }
  let path = u.pathname.replace(/\/$/, '');
  if (!path.includes('/comments/')) {
    // Shortlinks only resolve via redirect to the canonical /comments/ URL:
    // redd.it/<id>, v.redd.it/<id>, and the /r/<sub>/s/<code> share links
    // Reddit now puts in copy-link. Follow it, then read that post's JSON.
    const res = await ctx.fetch(u.href, { credentials: 'include' }).catch(() => null);
    const finalPath = res ? new URL(res.url).pathname.replace(/\/$/, '') : '';
    if (!finalPath.includes('/comments/')) {
      throw new ExtractorError('unsupported', 'Only direct Reddit post links are supported.');
    }
    path = finalPath;
  }
  if (!path.includes('/comments/')) {
    throw new ExtractorError('unsupported', 'Only direct Reddit post links are supported.');
  }
  const postUrl = `https://www.reddit.com${path}.json?raw_json=1`;
  const data = (await fetchJson(ctx, postUrl)) as { 0: { data: { children: { data: unknown }[] } } };
  const post = data?.[0]?.data?.children?.[0]?.data;
  if (!post) {
    throw new ExtractorError('private_or_unavailable', 'This post is private, deleted, or unavailable in this region.');
  }
  const parsed = redditPostMedia(post);
  if (parsed.items.length) return parsed.items;
  if (parsed.video) {
    const filename = sanitizeFilename(`reddit_${String((post as { id?: unknown }).id ?? 'video')}.mp4`);
    const { dashUrl, hlsUrl, fallbackUrl } = parsed.video;
    if (dashUrl) return [{ url: dashUrl, filename, kind: 'video', mux: 'dash' }];
    if (hlsUrl) return [{ url: hlsUrl, filename, kind: 'video', mux: 'hls' }];
    if (fallbackUrl) return [{ url: fallbackUrl, filename, kind: 'video' }];
  }
  throw new ExtractorError('extractor_broken', "The extractor couldn't read this post — the site may have changed. Try again later.");
}
