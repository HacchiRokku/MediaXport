import { fxtwitterMedia } from '../lib/parsers';
import { ExtractorError, type MediaItem } from '../lib/types';
import { needItems, tweetIdFromUrl, type ExtractCtx } from '../lib/fetchers';

export async function extractX(ctx: ExtractCtx, url: string): Promise<MediaItem[]> {
  const id = tweetIdFromUrl(url);
  if (!id) throw new ExtractorError('invalid_url', "That doesn't look like an X/Twitter post link.");
  let data: unknown;
  try {
    data = await ctx.fetch(`https://api.fxtwitter.com/2/status/${id}`, {
      headers: { accept: 'application/json' },
    }).then(async (r) => {
      if (!r.ok) throw new Error(`fx ${r.status}`);
      return r.json();
    });
  } catch {
    // fxtwitter unavailable/blocked for this post — caller surfaces the
    // generic broken-extractor message; protected posts land here too.
    throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
  }
  const items = fxtwitterMedia(data);
  if (!items.length) {
    throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
  }
  return needItems(items);
}
