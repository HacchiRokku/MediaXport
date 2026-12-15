import { pixivPageUrls } from '../lib/parsers';
import { ExtractorError, sanitizeFilename, type MediaItem } from '../lib/types';
import { fetchJson, pixivIdFromUrl, type ExtractCtx } from '../lib/fetchers';

export async function extractPixiv(ctx: ExtractCtx, url: string): Promise<MediaItem[]> {
  const id = pixivIdFromUrl(url);
  if (!id) throw new ExtractorError('invalid_url', "That doesn't look like a Pixiv artwork link.");
  const headers = { referer: 'https://www.pixiv.net/' };
  const illust = (await fetchJson(ctx, `https://www.pixiv.net/ajax/illust/${id}`, true).catch((e) => {
    // fetchJson doesn't take custom headers; illust endpoint works with cookies alone.
    throw e;
  })) as { body?: { illustType?: number } };
  if (illust?.body?.illustType === 2) {
    throw new ExtractorError('unsupported', 'Animated (ugoira) works are not supported in the extension yet.');
  }
  const pages = await ctx.fetch(`https://www.pixiv.net/ajax/illust/${id}/pages`, {
    credentials: 'include',
    headers,
  }).then(async (r) => {
    if (r.status === 401 || r.status === 403) {
      throw new ExtractorError('login_required', 'This work needs a logged-in Pixiv session. Open it logged in in this browser and try again.');
    }
    if (!r.ok) throw new ExtractorError('private_or_unavailable', 'This work is private, deleted, or unavailable.');
    return r.json() as Promise<{ body?: unknown }>;
  });
  const urls = pixivPageUrls(pages.body);
  if (!urls.length) {
    throw new ExtractorError('login_required', 'This work needs a logged-in Pixiv session. Open it logged in in this browser and try again.');
  }
  return urls.slice(0, 100).map((u, i) => {
    const ext = (u.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? '.jpg').toLowerCase();
    return { url: u, filename: sanitizeFilename(`pixiv_${id}_p${i}${ext}`), kind: 'image' as const };
  });
}
