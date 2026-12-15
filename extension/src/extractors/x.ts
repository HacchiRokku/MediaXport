import { fxtwitterMedia } from '../lib/parsers';
import { ExtractorError, type MediaItem } from '../lib/types';
import { needItems, tweetIdFromUrl, type ExtractCtx } from '../lib/fetchers';

const LOGIN_MSG = 'This post needs a logged-in session. Open the post logged in in this browser and try again.';

export async function extractX(ctx: ExtractCtx, url: string): Promise<MediaItem[]> {
  const id = tweetIdFromUrl(url);
  if (!id) throw new ExtractorError('invalid_url', "That doesn't look like an X/Twitter post link.");
  let data: unknown;
  try {
    const res = await ctx.fetch(`https://api.fxtwitter.com/2/status/${id}`, {
      headers: { accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) throw new ExtractorError('login_required', LOGIN_MSG);
    if (!res.ok) throw new Error(`fx ${res.status}`);
    data = await res.json();
  } catch (e) {
    if (e instanceof ExtractorError) throw e;
    // Network failure / fxtwitter down / deleted post — not a login problem.
    throw new ExtractorError('extractor_broken', "Couldn't read this post — the source may be unavailable, or the post needs a logged-in session. Try again later.");
  }
  const items = fxtwitterMedia(data);
  if (!items.length) {
    throw new ExtractorError('extractor_broken', 'This post has no downloadable media, or it needs a logged-in session to view.');
  }
  return needItems(items);
}
