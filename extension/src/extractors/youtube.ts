import { ExtractorError, sanitizeFilename, type MediaItem } from '../lib/types.ts';
import type { ExtractCtx } from '../lib/fetchers';

// In-extension YouTube extraction via the Innertube player API with the
// IOS_PRODUCER client: verified live (2026-12) to return plain media URLs
// (no signatureCipher deciphering, no PO token, no SABR-only formats) whose
// Range downloads work cumulatively — unlike ANDROID_VR URLs, which 403
// past the first ~1 MB (SABR-gated). IOS_PRODUCER only offers H.264/MP4A,
// matching the server lane's policy: best AVC <=1080p + best MP4A audio,
// muxed in-extension; MP3 = best audio track encoded.

const PLAYER_URL =
  'https://youtubei.googleapis.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8&prettyPrint=false';
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec {
  return v && typeof v === 'object' ? (v as Rec) : {};
}

export function videoIdFromUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname;
    if (host === 'youtu.be') return u.pathname.split('/').filter(Boolean)[0] ?? null;
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      const v = u.searchParams.get('v');
      if (v) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') return parts[1] ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export interface YtFormat {
  itag: number;
  url: string;
  mimeType: string;
  height: number;
  bitrate: number;
  contentLength: number;
}

function parseFormats(list: unknown): YtFormat[] {
  if (!Array.isArray(list)) return [];
  const out: YtFormat[] = [];
  for (const raw of list) {
    const f = rec(raw);
    // Ciphered entries carry signatureCipher instead of url — skip them;
    // ANDROID_VR should not produce any, but never assume.
    if (typeof f.url !== 'string' || !f.url.startsWith('http') || typeof f.mimeType !== 'string') continue;
    out.push({
      itag: Number(f.itag ?? 0),
      url: f.url,
      mimeType: f.mimeType,
      height: Number(f.height ?? 0),
      bitrate: Number(f.bitrate ?? 0),
      contentLength: Number(f.contentLength ?? 0),
    });
  }
  return out;
}

export interface YtSelection {
  video?: YtFormat;
  audio?: YtFormat;
  /** Single-file muxed format (itag 18-class) when no adaptive pair exists. */
  muxed?: YtFormat;
}

export function selectYouTubeFormats(playerResp: unknown, format: string): YtSelection {
  const sd = rec(rec(playerResp).streamingData);
  const adaptive = parseFormats(sd.adaptiveFormats);
  const muxedAll = parseFormats(sd.formats);
  const isAudio = (f: YtFormat) => f.mimeType.startsWith('audio/');
  const audioPool = adaptive.filter(isAudio);
  // Prefer MP4A audio (matches server's ba[acodec^=mp4a]); fall back to any audio.
  const bestAudio = (pool: YtFormat[]) =>
    pool.filter((f) => f.mimeType.startsWith('audio/mp4')).reduce<YtFormat | undefined>(
      (a, b) => (!a || b.bitrate > a.bitrate ? b : a),
      undefined,
    ) ?? pool.reduce<YtFormat | undefined>((a, b) => (!a || b.bitrate > a.bitrate ? b : a), undefined);

  if (format === 'mp3') {
    const audio = bestAudio(audioPool);
    if (!audio) throw new ExtractorError('extractor_broken', "The extractor couldn't read this video — the site may have changed. Try again later.");
    return { audio };
  }

  const audio = bestAudio(audioPool);
  const videos = adaptive.filter((f) => !isAudio(f));
  const byHeightBitrate = (a: YtFormat, b: YtFormat) => b.height - a.height || b.bitrate - a.bitrate;
  const fits = (v: YtFormat) =>
    !v.contentLength || !audio?.contentLength || v.contentLength + audio.contentLength <= MAX_TOTAL_BYTES;

  const avc = videos.filter((f) => f.mimeType.includes('avc1'));
  // Server policy: best AVC <=1080p (step down only to fit the in-browser cap).
  const pickAvc = [...avc.filter((f) => f.height <= 1080)].sort(byHeightBitrate).find(fits)
    ?? [...avc].sort(byHeightBitrate)[0];
  if (pickAvc) return { video: pickAvc, audio };
  const any1080 = [...videos.filter((f) => f.height <= 1080)].sort(byHeightBitrate).find(fits)
    ?? [...videos].sort(byHeightBitrate)[0];
  if (any1080) return { video: any1080, audio };
  const muxed = [...muxedAll].sort(byHeightBitrate)[0];
  if (muxed) return { muxed };
  throw new ExtractorError('extractor_broken', "The extractor couldn't read this video — the site may have changed. Try again later.");
}

export async function extractYoutube(ctx: ExtractCtx, url: string, format = 'mp4'): Promise<MediaItem[]> {
  const videoId = videoIdFromUrl(url);
  if (!videoId) {
    throw new ExtractorError('unsupported', 'Only direct YouTube video links are supported.');
  }
  const res = await ctx.fetch(PLAYER_URL, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '92',
      'X-YouTube-Client-Version': '0.147.945',
      'User-Agent': 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'IOS_PRODUCER',
          clientVersion: '0.147.945',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          userAgent: 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
          osName: 'iPhone',
          osVersion: '18.3.2.22D82',
          hl: 'en',
          gl: 'US',
        },
      },
      videoId,
      playbackContext: { contentPlaybackContext: { vis: 0, splay: false } },
      racy: false,
      contentCheckOk: true,
    }),
  }).catch(() => null);
  if (!res) throw new ExtractorError('extractor_broken', "The extractor couldn't reach YouTube. Try again later.");
  if (!res.ok) throw new ExtractorError('extractor_broken', "The extractor couldn't read this video — the site may have changed. Try again later.");
  const data = (await res.json().catch(() => null)) as Rec | null;
  const status = String(rec(data?.playabilityStatus).status ?? '');
  if (status && status !== 'OK') {
    if (status === 'LOGIN_REQUIRED') {
      throw new ExtractorError('login_required', 'This video needs a logged-in session. Open it logged in in this browser and try again.');
    }
    if (status === 'UNPLAYABLE' || status === 'ERROR') {
      throw new ExtractorError('private_or_unavailable', 'This video is private, deleted, or unavailable in this region.');
    }
    throw new ExtractorError('extractor_broken', "The extractor couldn't read this video — the site may have changed. Try again later.");
  }
  const sel = selectYouTubeFormats(data, format);
  const base = sanitizeFilename(`youtube_${videoId}`);
  if (format === 'mp3') {
    return [{ url: sel.audio!.url, filename: `${base}.mp3`, kind: 'audio', mux: 'files' }];
  }
  if (sel.muxed) return [{ url: sel.muxed.url, filename: `${base}.mp4`, kind: 'video' }];
  return [{
    url: sel.video!.url,
    ...(sel.audio ? { audioUrl: sel.audio.url } : {}),
    filename: `${base}.mp4`,
    kind: 'video',
    mux: 'files',
  }];
}

export function extractYoutubeStub(): Promise<MediaItem[]> {
  return Promise.reject(
    new ExtractorError('unsupported', 'YouTube downloading is only available in the full extension build — install it from GitHub Releases.'),
  );
}
