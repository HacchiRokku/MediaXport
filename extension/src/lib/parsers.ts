import type { MediaItem } from './types.ts';
import { extOf, sanitizeFilename } from './types.ts';

// Pure parsers shared by the extension background and the site's X-direct
// path. Ported from the server-side parsers in services/extractor (same
// fixture shapes); keep them free of DOM/node APIs so node --test can run
// them, and MAIN-world bundles can include them.

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec {
  return v && typeof v === 'object' ? (v as Rec) : {};
}

export function fxtwitterMedia(data: unknown): MediaItem[] {
  const root = rec(data);
  const tweet = rec(root.tweet ?? root.status);
  const media = rec(tweet.media).all;
  const out: MediaItem[] = [];
  if (!Array.isArray(media)) return out;
  media.forEach((raw, i) => {
    const item = rec(raw);
    const kind = item.type;
    if (kind === 'photo') {
      let url = typeof item.url === 'string' ? item.url.replace('name=small', 'name=orig') : '';
      if (url) out.push({ url, filename: sanitizeFilename(`tweet_photo_${i}${extOf(url, '.jpg')}`), kind: 'image' });
    } else if (kind === 'video' || kind === 'animation') {
      const formats = (Array.isArray(item.formats) ? item.formats : [])
        .map(rec)
        .filter((f) => f.container === 'mp4' && typeof f.url === 'string');
      if (formats.length) {
        const under = formats.filter((f) => ((f.bitrate as number) || 0) <= 12_000_000);
        const best = (under.length ? under : formats).reduce((a, b) =>
          ((b.bitrate as number) || 0) > ((a.bitrate as number) || 0) ? b : a,
        );
        out.push({ url: String(best.url), filename: sanitizeFilename(`tweet_video_${i}.mp4`), kind: 'video' });
        return;
      }
      const variants = (Array.isArray(item.variants) ? item.variants : [])
        .map(rec)
        .filter((v) => v.content_type === 'video/mp4' && typeof v.url === 'string');
      if (variants.length) {
        const best = variants.reduce((a, b) => ((b.bitrate as number) || 0) > ((a.bitrate as number) || 0) ? b : a);
        out.push({ url: String(best.url), filename: sanitizeFilename(`tweet_video_${i}.mp4`), kind: 'video' });
      } else if (typeof item.url === 'string' && /\.mp4($|\?)/i.test(item.url)) {
        out.push({ url: item.url, filename: sanitizeFilename(`tweet_video_${i}.mp4`), kind: 'video' });
      }
    }
  });
  return out;
}

/**
 * X post media from the page's embedded JSON (video_info variants +
 * media_url_https photos). Lets the extension read a post from the
 * visitor's own logged-in x.com tab instead of asking fxtwitter.
 * Picks the best MP4 variant at or under ~12 Mbps, like fxtwitterMedia.
 */
export function xMediaFromHtml(html: string): MediaItem[] {
  const out: MediaItem[] = [];
  const seen = new Set<string>();
  const add = (url: string, kind: MediaItem['kind'], base: string) => {
    if (!url.startsWith('http') || seen.has(url)) return;
    seen.add(url);
    out.push({ url, filename: sanitizeFilename(`${base}_${out.length}${extOf(url, kind === 'video' ? '.mp4' : '.jpg')}`), kind });
  };
  for (const seg of html.matchAll(/"video_info"\s*:\s*\{[^}]*?"variants"\s*:\s*\[([^\]]*)\]/g)) {
    const variants: { url: string; bitrate: number }[] = [];
    for (const m of seg[1].matchAll(/"content_type"\s*:\s*"video\\?\/mp4"[^}]*?"bitrate"\s*:\s*(\d+)[^}]*?"url"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
      variants.push({ url: unescapeJsonStr(m[2]), bitrate: Number(m[1]) });
    }
    if (!variants.length) continue;
    const under = variants.filter((v) => v.bitrate <= 12_000_000);
    const best = (under.length ? under : variants).reduce((a, b) => (b.bitrate > a.bitrate ? b : a));
    add(best.url, 'video', 'tweet_video');
  }
  for (const m of html.matchAll(/"media_url_https"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
    let url = unescapeJsonStr(m[1]).replace('name=small', 'name=orig');
    if (!/[?&]name=/.test(url)) url += (url.includes('?') ? '&' : '?') + 'name=orig';
    add(url, 'image', 'tweet_photo');
  }
  return out;
}

export function pixivPageUrls(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  const out: string[] = [];
  for (const page of body) {
    const orig = rec(rec(page).urls).original;
    if (typeof orig === 'string' && orig) out.push(orig);
  }
  return out;
}

export interface RedditVideo {
  /** DASH manifest (.mpd) URL. */
  dashUrl?: string;
  /** HLS manifest (.m3u8) URL. */
  hlsUrl?: string;
  /** Progressive fallback MP4 (single file; may lack audio). */
  fallbackUrl?: string;
}

export interface RedditParse {
  items: MediaItem[];
  video?: RedditVideo;
}

export function redditPostMedia(postRaw: unknown): RedditParse {
  const post = rec(postRaw);
  const items: MediaItem[] = [];
  const meta = rec(post.media_metadata);
  const galleryItems = rec(rec(post.gallery_data).items);
  const galleryList = Array.isArray(galleryItems) ? galleryItems : [];
  const order = galleryList
    .map((x) => rec(x).media_id)
    .filter((x): x is string => typeof x === 'string');
  const ids = order.length ? order : Object.keys(meta);
  for (const mid of ids.slice(0, 100)) {
    const s = rec(rec(meta[mid]).s);
    const url = (s.u ?? s.gif ?? s.mp4) as string | undefined;
    if (!url) continue;
    const clean = url.replace(/&amp;/g, '&');
    const isVideo = Boolean(s.mp4) && !s.u;
    items.push({
      url: clean,
      filename: sanitizeFilename(`reddit_${mid}${extOf(clean, '.jpg')}`),
      kind: isVideo ? 'video' : 'image',
    });
  }
  if (items.length) return { items };
  const destUrl = typeof post.url_overridden_by_dest === 'string' ? post.url_overridden_by_dest : '';
  // External image posts (dest is a direct image file off-reddit) count too.
  if (post.post_hint === 'image' || destUrl.includes('i.redd.it') || /\.(png|jpe?g|gif|webp)(\?.*)?$/i.test(destUrl)) {
    const clean = destUrl.replace(/&amp;/g, '&');
    if (clean) {
      items.push({
        url: clean,
        filename: sanitizeFilename(`reddit_${String(post.id ?? 'post')}${extOf(clean, '.jpg')}`),
        kind: 'image',
      });
      return { items };
    }
  }
  // Video lives under media.reddit_video, but many posts only populate
  // secure_media.reddit_video — read whichever is present.
  const rv = rec(rec(post.media).reddit_video);
  const sv = rec(rec(post.secure_media).reddit_video);
  const v = Object.keys(rv).length ? rv : sv;
  const str = (k: string) => (typeof v[k] === 'string' && v[k] ? (v[k] as string) : undefined);
  const video: RedditVideo = {};
  if (str('dash_url')) video.dashUrl = str('dash_url');
  if (str('hls_url')) video.hlsUrl = str('hls_url');
  if (str('fallback_url')) video.fallbackUrl = str('fallback_url');
  if (Object.keys(video).length) return { items: [], video };
  return { items: [] };
}

function findDeep(root: unknown, pred: (o: Rec) => boolean, depth = 0, out: Rec[] = []): Rec[] {
  if (!root || typeof root !== 'object' || depth > 12) return out;
  if (Array.isArray(root)) {
    for (const v of root) findDeep(v, pred, depth + 1, out);
    return out;
  }
  const o = root as Rec;
  if (pred(o)) out.push(o);
  for (const v of Object.values(o)) findDeep(v, pred, depth + 1, out);
  return out;
}

function firstStringUrl(v: unknown): string | null {
  if (typeof v === 'string' && /^https?:\/\//.test(v)) return v;
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = firstStringUrl(x);
      if (s) return s;
    }
  }
  if (v && typeof v === 'object') {
    for (const x of Object.values(v as Rec)) {
      const s = firstStringUrl(x);
      if (s) return s;
    }
  }
  return null;
}

export function tiktokMediaFromData(data: unknown): MediaItem[] {
  const nodes = findDeep(data, (o) =>
    typeof o.downloadAddr === 'string' || typeof o.playAddr === 'string' || Array.isArray(o.images),
  );
  const items: MediaItem[] = [];
  for (const node of nodes) {
    const videoUrl =
      firstStringUrl(node.downloadAddr) ?? firstStringUrl(node.playAddr) ?? firstStringUrl(node.video);
    if (videoUrl && /\.mp4($|\?)/i.test(videoUrl)) {
      items.push({ url: videoUrl, filename: sanitizeFilename(`tiktok_video${extOf(videoUrl, '.mp4')}`), kind: 'video' });
      break;
    }
  }
  if (items.length) return items;
  for (const node of nodes) {
    const images = Array.isArray(node.images) ? node.images : [];
    images.forEach((img, i) => {
      const url = firstStringUrl(img) ?? firstStringUrl(rec(img).urlList);
      if (url) {
        items.push({ url, filename: sanitizeFilename(`tiktok_image_${i}${extOf(url, '.jpg')}`), kind: 'image' });
      }
    });
    if (items.length) break;
  }
  return items;
}

export function ogMeta(html: string, prop: string): string | null {
  const m = html.match(new RegExp(`property="${prop}"[^>]*content="([^"]+)"`))
    ?? html.match(new RegExp(`content="([^"]+)"[^>]*property="${prop}"`));
  return m ? m[1].replace(/&amp;/g, '&') : null;
}

function unescapeJsonStr(s: string): string {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return s.replace(/\\u002F/g, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  }
}

export function scanVideoUrls(texts: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (url: string) => {
    if (url.startsWith('http') && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  };
  for (const text of texts) {
    // Instagram reels: progressive MP4s live in "video_versions" entries
    // ({type,url,width,height}); the <video> element itself is a blob:
    // MSE source and DASH BaseURLs are video-only renditions. Take the
    // largest entry of the first video_versions array as the top result.
    for (const seg of text.matchAll(/"video_versions"\s*:\s*\[([^\]]*)\]/g)) {
      let best: { url: string; area: number } | null = null;
      for (const e of seg[1].matchAll(/"url"\s*:\s*"((?:\\.|[^"\\])*)"[^}]*?"width"\s*:\s*(\d+)[^}]*?"height"\s*:\s*(\d+)/g)) {
        const area = Number(e[2]) * Number(e[3]);
        if (!best || area > best.area) best = { url: unescapeJsonStr(e[1]), area };
      }
      if (best) {
        add(best.url);
        break;
      }
    }
    for (const m of text.matchAll(/"(?:video_url|hd_src|sd_src|playAddr|downloadAddr)"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
      add(unescapeJsonStr(m[1]));
    }
  }
  return out;
}

export interface ImageCandidate {
  url: string;
  width: number;
  height: number;
}

export function scanImageCandidates(texts: string[]): ImageCandidate[] {
  const out: ImageCandidate[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const chunk of text.matchAll(/\{[^{}]*\}/g)) {
      const obj = chunk[0];
      const urlM = obj.match(/"url"\s*:\s*"((?:\\.|[^"\\])*)"/);
      const wM = obj.match(/"width"\s*:\s*(\d+)/);
      const hM = obj.match(/"height"\s*:\s*(\d+)/);
      if (!urlM || !wM || !hM) continue;
      const url = unescapeJsonStr(urlM[1]);
      if (!url.startsWith('http') || seen.has(url)) continue;
      seen.add(url);
      out.push({ url, width: Number(wM[1]), height: Number(hM[1]) });
    }
  }
  return out.sort((a, b) => b.width * b.height - a.width * a.height);
}
