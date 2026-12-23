import { ExtractorError } from './types.ts';

// Pure DASH/HLS manifest parsing + segment fetching for splitting a streamed
// post (Reddit v.redd.it) into single-track byte strings that FFmpeg can
// stream-copy mux. No DOM APIs (service workers have no DOMParser, and
// node --test imports this file directly), so manifests are scanned with
// regexes over the machine-generated tags.

export interface SegmentRef {
  url: string;
  /** Inclusive byte range [start, end] when the manifest addresses one file by range. */
  range?: [number, number];
}

export interface MuxPlan {
  video: SegmentRef[];
  audio?: SegmentRef[];
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const MAX_SEGMENTS = 10_000;
const MAX_TRACK_BYTES = 150 * 1024 * 1024;

function broken(msg = "The extractor couldn't read this streaming manifest — the site may have changed. Try again later."): ExtractorError {
  return new ExtractorError('extractor_broken', msg);
}

// ---------- generic tag scanning ----------

function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

interface SegTemplate {
  media?: string;
  initialization?: string;
  timescale: number;
  duration?: number;
  startNumber: number;
  timeline?: { t: number; d: number; r: number }[];
}

interface SegList {
  initUrl?: string;
  segments: { media: string; range?: [number, number] }[];
}

function parseTemplate(tag: string, inner: string): SegTemplate {
  const a = attrsOf(tag);
  const timeline: { t: number; d: number; r: number }[] = [];
  for (const m of inner.matchAll(/<S\b([^>]*)>/g)) {
    const sa = attrsOf(m[1]);
    timeline.push({ t: Number(sa.t ?? 0), d: Number(sa.d ?? 0), r: Number(sa.r ?? 0) || 0 });
  }
  return {
    media: a.media,
    initialization: a.initialization,
    timescale: Number(a.timescale ?? 1) || 1,
    duration: a.duration ? Number(a.duration) : undefined,
    startNumber: Number(a.startNumber ?? 1) || 0,
    timeline: timeline.length ? timeline : undefined,
  };
}

function parseList(inner: string): SegList {
  const list: SegList = { segments: [] };
  const init = inner.match(/<Initialization\b([^>]*)>/);
  if (init) list.initUrl = attrsOf(init[1]).sourceURL;
  for (const m of inner.matchAll(/<Segment\b([^>]*)>/g)) {
    const a = attrsOf(m[1]);
    if (!a.media) continue;
    let range: [number, number] | undefined;
    if (a.mediaRange) {
      const [s, e] = a.mediaRange.split('-').map(Number);
      if (Number.isFinite(s) && Number.isFinite(e)) range = [s, e];
    }
    list.segments.push({ media: a.media, range });
  }
  return list;
}

function parseIsoDuration(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const m = s.match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

function subst(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\$(\w+)(?:%0(\d+)d)?\$/g, (whole, name: string, pad?: string) => {
    const v = vars[name];
    if (v === undefined) return whole;
    const s = String(v);
    return pad ? s.padStart(Number(pad), '0') : s;
  });
}

interface Rep {
  kind: 'video' | 'audio';
  id: string;
  bandwidth: number;
  area: number;
  base: string;
  template?: SegTemplate;
  list?: SegList;
}

function kindOf(a: Record<string, string>): 'video' | 'audio' | null {
  const mime = a.mimeType ?? a.contentType ?? '';
  if (mime.startsWith('video')) return 'video';
  if (mime.startsWith('audio')) return 'audio';
  const codecs = a.codecs ?? '';
  if (/^(avc|hev|hvc|vp|av01)/.test(codecs)) return 'video';
  if (/^(mp4a|aac)/.test(codecs)) return 'audio';
  return null;
}

export function parseMpd(xml: string, manifestUrl: string): MuxPlan {
  const mpdAttrs = attrsOf(xml.match(/<MPD\b([^>]*)>/)?.[1] ?? '');
  const presDuration = parseIsoDuration(mpdAttrs.mediaPresentationDuration);
  let base = manifestUrl;
  let periodTemplate: SegTemplate | undefined;
  let periodList: SegList | undefined;
  let adaptKind: 'video' | 'audio' | null = null;
  let adaptTemplate: SegTemplate | undefined;
  let adaptList: SegList | undefined;
  let adaptBase = base;
  let cur: Rep | null = null;
  let repTemplate: SegTemplate | undefined;
  let repList: SegList | undefined;
  const reps: Rep[] = [];

  const flush = () => {
    if (!cur) return;
    cur.template = repTemplate ?? adaptTemplate ?? periodTemplate;
    cur.list = repList ?? adaptList ?? periodList;
    reps.push(cur);
    cur = null;
    repTemplate = undefined;
    repList = undefined;
  };

  const tagRe = /<(\/?)([A-Za-z][\w:]*)\b([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml))) {
    const closing = m[1] === '/';
    const name = m[2];
    const tag = m[0];
    if (closing) {
      if (name === 'AdaptationSet') { flush(); adaptKind = null; adaptTemplate = undefined; adaptList = undefined; }
      continue;
    }
    if (name === 'BaseURL') {
      const rest = xml.slice(tagRe.lastIndex);
      const text = rest.slice(0, rest.indexOf('<')).trim();
      if (text) {
        const resolved = new URL(text, cur ? adaptBase : base).href;
        if (cur) cur.base = resolved; else if (adaptKind) adaptBase = resolved; else base = resolved;
      }
    } else if (name === 'Period') {
      base = manifestUrl;
    } else if (name === 'AdaptationSet') {
      flush();
      const a = attrsOf(tag);
      adaptKind = kindOf(a);
      adaptTemplate = undefined;
      adaptList = undefined;
      adaptBase = base;
    } else if (name === 'Representation') {
      flush();
      const a = attrsOf(tag);
      const kind = adaptKind ?? kindOf(a) ?? (a.width || a.height ? 'video' : null);
      if (!kind) continue;
      cur = {
        kind,
        id: a.id ?? '',
        bandwidth: Number(a.bandwidth ?? 0) || 0,
        area: (Number(a.width ?? 0) || 0) * (Number(a.height ?? 0) || 0),
        base: adaptBase,
      };
    } else if (name === 'SegmentTemplate' || name === 'SegmentList') {
      const segStart = tagRe.lastIndex;
      const closeIdx = xml.indexOf(`</${name}>`, segStart);
      const inner = closeIdx >= 0 ? xml.slice(segStart, closeIdx) : '';
      const parsed = name === 'SegmentTemplate' ? parseTemplate(tag, inner) : parseList(inner);
      if (name === 'SegmentTemplate') {
        if (cur) repTemplate = parsed as SegTemplate;
        else if (adaptKind) adaptTemplate = parsed as SegTemplate;
        else periodTemplate = parsed as SegTemplate;
      } else {
        if (cur) repList = parsed as SegList;
        else if (adaptKind) adaptList = parsed as SegList;
        else periodList = parsed as SegList;
      }
      if (closeIdx >= 0) tagRe.lastIndex = closeIdx + name.length + 3;
    }
  }
  flush();

  const buildTrack = (rep: Rep): SegmentRef[] => {
    const vars = { RepresentationID: rep.id, Bandwidth: rep.bandwidth };
    const out: SegmentRef[] = [];
    const push = (urlText: string, range?: [number, number]) => {
      out.push({ url: new URL(urlText, rep.base).href, range });
    };
    if (rep.list) {
      if (rep.list.initUrl) push(subst(rep.list.initUrl, vars));
      for (const s of rep.list.segments) push(subst(s.media, vars), s.range);
    } else if (rep.template) {
      const t = rep.template;
      if (t.initialization) push(subst(t.initialization, vars));
      if (!t.media) throw broken();
      const times: number[] = [];
      if (t.timeline) {
        let acc = 0;
        for (const s of t.timeline) {
          // S@t is the start time (timescale units); omitted = continue from previous.
          if (s.t) acc = s.t;
          for (let k = 0; k <= s.r; k++) {
            times.push(acc);
            acc += s.d;
          }
        }
      } else if (t.duration) {
        const durSec = presDuration ?? 0;
        const segSec = t.duration / t.timescale;
        if (!durSec || !segSec) throw broken('The streaming manifest has no segment timing — cannot mux this video.');
        const count = Math.ceil(durSec / segSec);
        for (let i = 0; i < count; i++) times.push(Math.round(i * t.duration));
      } else {
        throw broken('The streaming manifest has no segment timing — cannot mux this video.');
      }
      times.forEach((time, i) => {
        push(subst(t.media as string, { ...vars, Number: t.startNumber + i, Time: time }));
      });
    } else {
      throw broken();
    }
    if (!out.length || out.length > MAX_SEGMENTS) throw broken();
    return out;
  };

  const best = (kind: 'video' | 'audio') => {
    const pool = reps.filter((r) => r.kind === kind);
    if (!pool.length) return undefined;
    return pool.reduce((a, b) => (b.bandwidth || b.area) > (a.bandwidth || a.area) ? b : a);
  };
  const videoRep = best('video');
  if (!videoRep) throw broken();
  const plan: MuxPlan = { video: buildTrack(videoRep) };
  const audioRep = best('audio');
  if (audioRep) plan.audio = buildTrack(audioRep);
  return plan;
}

// ---------- HLS ----------

function parseAttrList(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w-]+)=("[^"]*"|[^,]*)/g)) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}

export function parseHlsMedia(text: string, baseUrl: string): SegmentRef[] {
  const out: SegmentRef[] = [];
  let pendingRange: [number, number] | undefined;
  let mapInit: SegmentRef | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrList(line.slice('#EXT-X-MAP:'.length));
      if (a.URI) {
        let range: [number, number] | undefined;
        if (a.BYTERANGE) { const [len, off] = a.BYTERANGE.split('@').map(Number); range = [off || 0, (off || 0) + len - 1]; }
        mapInit = { url: new URL(a.URI, baseUrl).href, range };
      }
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const [len, off] = line.slice('#EXT-X-BYTERANGE:'.length).split('@').map(Number);
      pendingRange = [off || 0, (off || 0) + (len || 0) - 1];
    } else if (!line.startsWith('#')) {
      out.push({ url: new URL(line, baseUrl).href, range: pendingRange });
      pendingRange = undefined;
      if (out.length > MAX_SEGMENTS) throw broken();
    }
  }
  return mapInit ? [mapInit, ...out] : out;
}

export async function resolveHlsPlan(fetchFn: FetchFn, masterText: string, masterUrl: string, signal?: AbortSignal): Promise<MuxPlan> {
  const variants: { url: string; bandwidth: number; audioGroup?: string }[] = [];
  const audioByGroup = new Map<string, string>();
  const lines = masterText.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttrList(line.slice('#EXT-X-MEDIA:'.length));
      if (a.TYPE === 'AUDIO' && a.URI && a['GROUP-ID']) audioByGroup.set(a['GROUP-ID'], new URL(a.URI, masterUrl).href);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttrList(line.slice('#EXT-X-STREAM-INF:'.length));
      const uri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
      if (uri) variants.push({ url: new URL(uri, masterUrl).href, bandwidth: Number(a.BANDWIDTH ?? 0) || 0, audioGroup: a.AUDIO });
    }
  }
  const getText = async (url: string) => {
    const res = await fetchFn(url, { credentials: 'include', signal });
    if (!res.ok) throw broken('Could not fetch the streaming manifest.');
    return res.text();
  };
  if (!variants.length) {
    // Already a media playlist.
    const video = parseHlsMedia(masterText, masterUrl);
    if (!video.length) throw broken();
    return { video };
  }
  const variant = variants.reduce((a, b) => (b.bandwidth > a.bandwidth ? b : a));
  const video = parseHlsMedia(await getText(variant.url), variant.url);
  if (!video.length) throw broken();
  const plan: MuxPlan = { video };
  const audioUri = variant.audioGroup ? audioByGroup.get(variant.audioGroup) : undefined;
  if (audioUri) {
    const audio = parseHlsMedia(await getText(audioUri), audioUri);
    if (audio.length) plan.audio = audio;
  }
  return plan;
}

// ---------- segment fetching ----------

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  if (total > MAX_TRACK_BYTES) throw new ExtractorError('file_too_large', 'A file exceeded the 150 MB in-browser limit. Use fewer/smaller items.');
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

export async function fetchTrack(refs: SegmentRef[], fetchFn: FetchFn, signal: AbortSignal | undefined, onProgress?: (done: number, total: number) => void): Promise<Uint8Array> {
  const parts: Uint8Array[] = new Array(refs.length);
  let done = 0;
  const batch = 4;
  for (let i = 0; i < refs.length; i += batch) {
    const slice = refs.slice(i, i + batch);
    const fetched = await Promise.all(slice.map(async (ref) => {
      const init: RequestInit = { credentials: 'include', signal };
      if (ref.range) init.headers = { Range: `bytes=${ref.range[0]}-${ref.range[1]}` };
      const res = await fetchFn(ref.url, init);
      if (!res.ok && res.status !== 206) throw broken('Could not fetch a video segment — the link may have expired.');
      return new Uint8Array(await res.arrayBuffer());
    }));
    fetched.forEach((buf, j) => { parts[i + j] = buf; });
    done += slice.length;
    onProgress?.(done, refs.length);
  }
  return concat(parts);
}

/** Fetch one whole file (e.g. a googlevideo adaptive format). Googlevideo
 * constraints observed: plain GETs and ranges past EOF 403, and a single
 * range window is capped at ~1-2 MB — so probe the total with a 1-byte
 * range, then fetch 1 MB refs (batched) clamped to the known total. */
export async function fetchWholeFile(
  url: string,
  fetchFn: FetchFn,
  signal?: AbortSignal,
  onProgress?: (doneBytes: number, totalBytes: number) => void,
): Promise<Uint8Array> {
  const CHUNK = 1024 * 1024;
  const probe = await fetchFn(url, { credentials: 'include', signal, headers: { Range: 'bytes=0-0' } });
  if (probe.status === 401 || probe.status === 403) {
    throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
  }
  if (!probe.ok && probe.status !== 206) throw broken('Could not fetch a media file — the link may have expired.');
  const total = Number((probe.headers.get('content-range') ?? '').match(/\/(\d+)$/)?.[1] ?? 0);
  const first = new Uint8Array(await probe.arrayBuffer());
  if (!total) {
    // No Content-Range: server ignored Range — treat the body as the file.
    if (!first.length) throw broken('Could not fetch a media file — the link may have expired.');
    return first;
  }
  if (total > MAX_TRACK_BYTES) {
    throw new ExtractorError('file_too_large', 'A file exceeded the 150 MB in-browser limit. Use fewer/smaller items.');
  }
  onProgress?.(first.length, total);
  if (first.length >= total) return first;
  // Sequential, in order: googlevideo 403s parallel/out-of-order ranges.
  const parts: Uint8Array[] = [first];
  let received = first.length;
  for (let start = first.length; start < total; start += CHUNK) {
    const res = await fetchFn(url, {
      credentials: 'include',
      signal,
      headers: { Range: `bytes=${start}-${Math.min(start + CHUNK - 1, total - 1)}` },
    });
    if (res.status === 416) break;
    if (res.status === 401 || res.status === 403) {
      throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
    }
    if (!res.ok && res.status !== 206) throw broken('Could not fetch a media file — the link may have expired.');
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!buf.length) break;
    parts.push(buf);
    received += buf.length;
    onProgress?.(received, total);
  }
  return concat(parts);
}

export async function fetchTracks(
  plan: MuxPlan,
  fetchFn: FetchFn,
  signal?: AbortSignal,
  onProgress?: (label: string, pct: number) => void,
): Promise<{ video: Uint8Array; audio?: Uint8Array }> {
  const total = plan.video.length + (plan.audio?.length ?? 0);
  let finished = 0;
  const report = () => onProgress?.('Downloading video segments…', Math.round((finished / total) * 100));
  const video = await fetchTrack(plan.video, fetchFn, signal, (d) => { finished = d; report(); });
  if (!plan.audio) return { video };
  finished = plan.video.length;
  const audio = await fetchTrack(plan.audio, fetchFn, signal, (d) => { finished = plan.video.length + d; report(); });
  return { video, audio };
}
