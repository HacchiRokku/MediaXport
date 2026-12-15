import { ogMeta, tiktokMediaFromData } from '../lib/parsers';
import { sanitizeFilename, type MediaItem } from '../lib/types';

// MAIN-world TikTok extractor: parse the page's embedded JSON state
// (SIGI_STATE / universal-data) inside the logged-in page, then DOM fallbacks.

function extractTiktok(): MediaItem[] {
  const els = [
    document.querySelector('#__UNIVERSAL_DATA_FOR__RENDER__'),
    document.querySelector('#SIGI_STATE'),
  ];
  for (const el of els) {
    const text = el?.textContent;
    if (!text) continue;
    try {
      const items = tiktokMediaFromData(JSON.parse(text));
      if (items.length) return items;
    } catch {
      // fall through to DOM/og extraction
    }
  }
  const items: MediaItem[] = [];
  const html = document.documentElement.outerHTML;
  const ogVideo = ogMeta(html, 'og:video');
  if (ogVideo && !ogVideo.includes('.m3u8')) {
    items.push({ url: ogVideo, filename: sanitizeFilename('tiktok_video.mp4'), kind: 'video' });
    return items;
  }
  const video = document.querySelector('video');
  const src = video?.getAttribute('src');
  if (src && src.startsWith('http')) {
    items.push({ url: src, filename: sanitizeFilename('tiktok_video.mp4'), kind: 'video' });
  }
  return items;
}

(globalThis as unknown as Record<string, unknown>).__mxTiktok = extractTiktok;
