declare const __MX_YOUTUBE__: boolean;
declare const __MX_BUILD__: string;

export type SiteId =
  | 'youtube'
  | 'facebook'
  | 'instagram'
  | 'twitter'
  | 'reddit'
  | 'threads'
  | 'tiktok'
  | 'pixiv';

export type MediaKind = 'video' | 'image' | 'audio';

export interface MediaItem {
  url: string;
  filename: string;
  kind: MediaKind;
  /** Set for streamed/adaptive sources: downloadJob muxes the tracks with FFmpeg instead of fetching url directly. */
  mux?: 'dash' | 'hls' | 'files';
  /** Second whole-file track (audio) for mux:'files' items (e.g. YouTube adaptive formats). */
  audioUrl?: string;
}

export class ExtractorError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const ERROR_TEXT: Record<string, string> = {
  login_required: 'This post needs a logged-in session. Open the post logged in in this browser and try again.',
  private_or_unavailable: 'This post is private, deleted, or unavailable in this region.',
  unsupported: 'This site\'s downloader is not available in this build yet.',
};

export function extError(code: string, message?: string): ExtractorError {
  return new ExtractorError(code, message ?? ERROR_TEXT[code] ?? 'Extraction failed.');
}

export function sanitizeFilename(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  const clean = base.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').trim().replace(/^\.+/, '');
  return clean || 'download';
}

export function extOf(url: string, fallback: string): string {
  try {
    const m = new URL(url).pathname.match(/\.[a-z0-9]{2,5}$/i);
    return m ? m[0].toLowerCase() : fallback;
  } catch {
    return fallback;
  }
}
