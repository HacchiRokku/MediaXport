import { redditPostMedia } from '../lib/parsers';
import { ExtractorError, type MediaItem } from '../lib/types';
import { fetchJson, type ExtractCtx } from '../lib/fetchers';

export async function extractReddit(ctx: ExtractCtx, url: string): Promise<MediaItem[]> {
  const u = new URL(url);
  const path = u.pathname.replace(/\/$/, '');
  let postUrl: string;
  if (path.includes('/comments/')) {
    postUrl = `https://www.reddit.com${path}.json?raw_json=1`;
  } else if (u.hostname === 'redd.it' || u.hostname.endsWith('.redd.it')) {
    postUrl = `https://www.reddit.com${path}.json?raw_json=1`;
  } else {
    throw new ExtractorError('unsupported', 'Only direct Reddit post links are supported.');
  }
  const data = (await fetchJson(ctx, postUrl)) as { 0: { data: { children: { data: unknown }[] } } };
  const post = data?.[0]?.data?.children?.[0]?.data;
  if (!post) {
    throw new ExtractorError('private_or_unavailable', 'This post is private, deleted, or unavailable in this region.');
  }
  const parsed = redditPostMedia(post);
  if (parsed.items.length) return parsed.items;
  if (parsed.dashUrl) {
    if (/\.mpd($|\?)/i.test(parsed.dashUrl)) {
      throw new ExtractorError('unsupported', 'Reddit video posts need DASH muxing, which is not supported in the extension yet. Images and galleries work.');
    }
    const ext = /\.mp4($|\?)/i.test(parsed.dashUrl) ? '.mp4' : '.webm';
    return [{ url: parsed.dashUrl, filename: `reddit_video${ext}`, kind: 'video' }];
  }
  throw new ExtractorError('extractor_broken', "The extractor couldn't read this post — the site may have changed. Try again later.");
}
