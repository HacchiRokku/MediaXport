import { ogMeta, scanImageCandidates, scanVideoUrls } from '../lib/parsers';
import { sanitizeFilename, type MediaItem } from '../lib/types';

// MAIN-world extractor for IG/FB/Threads post pages. Runs inside the post
// page itself (visitor logged in), so embedded JSON and DOM media elements
// are available first-party. Returns URLs + metadata only; downloading is
// the background's job. Self-contained after bundling (no imports at runtime
// beyond what esbuild inlines).

function bestFromSrcset(srcset: string): string | null {
  let best: { url: string; w: number } | null = null;
  for (const part of srcset.split(',')) {
    const m = part.trim().match(/^(\S+)\s+(\d+)w$/);
    if (!m) continue;
    const w = Number(m[2]);
    if (!best || w > best.w) best = { url: m[1], w };
  }
  return best?.url ?? null;
}

function extractMeta(): MediaItem[] {
  const doc = document;
  const html = doc.documentElement.outerHTML;
  const items: MediaItem[] = [];
  const seen = new Set<string>();
  const push = (url: string | null | undefined, kind: MediaItem['kind'], base: string) => {
    if (!url || !url.startsWith('http') || seen.has(url)) return;
    seen.add(url);
    const ext = (url.match(/\.[a-z0-9]{2,5}(?=$|\?)/i)?.[0] ?? (kind === 'video' ? '.mp4' : '.jpg')).toLowerCase();
    items.push({ url, filename: sanitizeFilename(`${base}_${items.length}${ext}`), kind });
  };

  const ogVideo = ogMeta(html, 'og:video') ?? ogMeta(html, 'og:video:url');
  if (ogVideo && !ogVideo.includes('.m3u8')) push(ogVideo, 'video', 'video');

  for (const v of Array.from(doc.querySelectorAll('video'))) {
    const src = v.getAttribute('src');
    if (src && src.startsWith('http')) push(src, 'video', 'video');
  }
  // Only scan raw page JSON for more video URLs when nothing simpler
  // matched: the scan also finds sd/hd variants of the same video.
  if (!items.length) {
    for (const url of scanVideoUrls([html])) push(url, 'video', 'video');
  }

  if (!items.length) {
    // Scope to the post body first: a bare `img` scan also grabs avatars
    // and UI icons all over the page. Tiny rendered images are UI chrome.
    const scoped = Array.from(doc.querySelectorAll('article img, [role="article"] img'));
    const pool = scoped.length ? scoped : Array.from(doc.querySelectorAll('[role="main"] img, main img'));
    for (const img of pool) {
      const el = img as HTMLImageElement;
      // Avatars/UI are tiny on screen even when their file is 150px+.
      // Once post media has been collected, the first tiny image marks
      // the comments/suggestions sections — stop instead of sweeping
      // them up as extra "images".
      const tiny = (el.clientWidth > 0 && el.clientWidth < 100) || (el.naturalWidth > 0 && el.naturalWidth < 100);
      if (tiny) {
        if (items.length) break;
        continue;
      }
      const fromSrcset = img.getAttribute('srcset') ? bestFromSrcset(img.getAttribute('srcset') as string) : null;
      push(fromSrcset ?? img.getAttribute('src'), 'image', 'image');
      if (items.length >= 100) break;
    }
  }
  if (!items.length) {
    for (const c of scanImageCandidates([html])) push(c.url, 'image', 'image');
  }
  if (!items.length) push(ogMeta(html, 'og:image'), 'image', 'image');
  return items;
}

(globalThis as unknown as Record<string, unknown>).__mxMeta = extractMeta;
