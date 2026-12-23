import browser from 'webextension-polyfill';
import { extractX } from './extractors/x';
import { extractReddit } from './extractors/reddit';
import { extractPixiv } from './extractors/pixiv';
import { extractMeta, extractTiktok, type TabCtx } from './extractors/meta';
import { extractYoutube, extractYoutubeStub } from './extractors/youtube';
import { ExtractorError, sanitizeFilename, type MediaItem, type SiteId } from './lib/types';
import { muxUrlToMp4 } from './lib/ffmpegRunner';

declare const __MX_YOUTUBE__: boolean;
declare const __MX_BUILD__: string;

const MAX_BLOB_BYTES = 150 * 1024 * 1024;
const DOWNLOADS_API_THRESHOLD = 50 * 1024 * 1024;

type Port = ReturnType<typeof browser.runtime.connect>;

function sniffKind(head: Uint8Array): 'manifest' | 'html' | 'empty' | null {
  if (head.length === 0) return 'empty';
  const text = new TextDecoder().decode(head.slice(0, 512));
  if (text.startsWith('#EXTM3U')) return 'manifest';
  const stripped = text.trim().toLowerCase();
  if (stripped.startsWith('<!doctype') || stripped.startsWith('<html') || stripped.startsWith('{')) return 'html';
  return null;
}

async function openTabExtract(url: string, file: string, globalName: string): Promise<unknown> {
  // Active (visible) tab on purpose: Instagram does not render post media
  // into hidden tabs, so an inactive tab scans an empty shell.
  const tab = await browser.tabs.create({ url, active: true });
  const tabId = tab.id;
  if (tabId === undefined) throw new ExtractorError('extractor_broken', 'Could not open a tab for this post.');
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const t = await browser.tabs.get(tabId).catch(() => null);
      if (!t || t.status === 'complete') break;
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    await browser.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: [file] });
    // Post pages are SPAs: media may only appear after hydration, which can
    // lag the load event. Retry a few times while the extractor finds
    // nothing instead of giving up on the first empty read.
    let result: unknown = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      const results = await browser.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (name: string) => {
          const fn = (globalThis as unknown as Record<string, unknown>)[name];
          return typeof fn === 'function' ? (fn as () => unknown)() : null;
        },
        args: [globalName],
      });
      result = results?.[0]?.result ?? null;
      if (result !== null && !(Array.isArray(result) && result.length === 0)) break;
      if (attempt < 11) await new Promise((r) => setTimeout(r, 900));
    }
    return result;
  } finally {
    await browser.tabs.remove(tabId).catch(() => {});
  }
}

function makeCtx(): TabCtx {
  return {
    fetch: (url, init) => fetch(url, init),
    openTabExtract,
  };
}

const EXTRACTORS: Record<SiteId, (ctx: TabCtx, url: string, format?: string) => Promise<MediaItem[]>> = {
  // Store builds exclude YouTube by policy: __MX_YOUTUBE__ is build-time
  // replaced, so the real extractor is tree-shaken out of store bundles.
  youtube: (ctx, url, format) => (__MX_YOUTUBE__ ? extractYoutube(ctx, url, format) : extractYoutubeStub()),
  facebook: (ctx, url) => extractMeta(ctx, url, 'facebook'),
  instagram: (ctx, url) => extractMeta(ctx, url, 'instagram'),
  twitter: (ctx, url) => extractX(ctx, url),
  reddit: (ctx, url) => extractReddit(ctx, url),
  threads: (ctx, url) => extractMeta(ctx, url, 'threads'),
  tiktok: (ctx, url) => extractTiktok(ctx, url),
  pixiv: (ctx, url) => extractPixiv(ctx, url),
};

function downloadsComplete(id: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('download timed out')), 10 * 60_000);
    type DownloadDelta = Parameters<Parameters<typeof browser.downloads.onChanged.addListener>[0]>[0];
    const listener = (delta: DownloadDelta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') {
        clearTimeout(timer);
        browser.downloads.onChanged.removeListener(listener);
        resolve();
      } else if (delta.state.current === 'interrupted') {
        clearTimeout(timer);
        browser.downloads.onChanged.removeListener(listener);
        reject(new Error('download interrupted'));
      }
    };
    browser.downloads.onChanged.addListener(listener);
  });
}

interface OutFile {
  name: string;
  kind: string;
  size: number;
  base64?: string;
  savedExternally?: boolean;
}

function toBase64(buf: Uint8Array): string {
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

// --- Reddit DASH/HLS mux --------------------------------------------------
// Chrome: segment fetch + FFmpeg run in the offscreen document (service
// workers die during long jobs); the result comes back here as base64 for
// normal-size files, or the offscreen doc saves >50 MB itself via the
// downloads API. Firefox has no offscreen API; its background page has a
// DOM, so the same runner executes inline-supplied context there.

const muxProgressCbs = new Map<string, (label: string, percent: number | null) => void>();

interface ChromeOffscreen {
  createDocument(opts: { url: string; reasons: string[]; justification: string }): Promise<void>;
}

async function ensureOffscreen(): Promise<ChromeOffscreen | null> {
  const offscreen = (globalThis as { chrome?: { offscreen?: ChromeOffscreen } }).chrome?.offscreen;
  if (!offscreen?.createDocument) return null;
  try {
    await offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Mux Reddit DASH/HLS video streams into a single MP4 with FFmpeg',
    });
    return offscreen;
  } catch (e) {
    // "Only a single offscreen document may be created" — it already exists.
    return /single offscreen|already exists/i.test(e instanceof Error ? e.message : '') ? offscreen : null;
  }
}

interface MuxOutcome {
  size: number;
  base64?: string;
  savedExternally?: boolean;
}

async function runMuxItem(
  item: MediaItem,
  muxId: string,
  signal: AbortSignal | undefined,
  onProgress: (label: string, percent: number | null) => void,
): Promise<MuxOutcome> {
  const filename = sanitizeFilename(item.filename);
  if ((await ensureOffscreen()) && typeof document === 'undefined') {
    muxProgressCbs.set(muxId, onProgress);
    const abort = () => {
      void browser.runtime.sendMessage({ type: 'mx:mux-cancel', jobId: muxId }).catch(() => {});
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'mx:mux-run',
        jobId: muxId,
        url: item.url,
        mux: item.mux,
        audioUrl: item.audioUrl,
        kind: item.kind,
        filename,
      })) as MuxOutcome & { error?: { code: string; message: string } } | undefined;
      if (res?.error) throw new ExtractorError(res.error.code, res.error.message);
      if (!res || typeof res.size !== 'number') throw new ExtractorError('extractor_broken', 'Muxing failed. Try again later.');
      return res;
    } finally {
      signal?.removeEventListener('abort', abort);
      muxProgressCbs.delete(muxId);
    }
  }
  // Firefox background page (has a DOM for blob URLs) or Chrome SW fallback.
  const bytes = await muxUrlToMp4(item.url, item.mux as 'dash' | 'hls' | 'files', (u, init) => fetch(u, init), {
    signal,
    onProgress,
    audioUrl: item.audioUrl,
    audioOnly: item.kind === 'audio',
  });
  if (bytes.length > DOWNLOADS_API_THRESHOLD && typeof document !== 'undefined') {
    const blobUrl = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: 'video/mp4' }));
    try {
      const id = await browser.downloads.download({ url: blobUrl, filename, saveAs: false, conflictAction: 'uniquify' });
      await downloadsComplete(id);
      return { size: bytes.length, savedExternally: true };
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    }
  }
  return { size: bytes.length, base64: toBase64(bytes) };
}

async function extractItems(site: SiteId, url: string, format?: string): Promise<MediaItem[]> {
  const extractor = EXTRACTORS[site];
  if (!extractor) throw new ExtractorError('unsupported', 'Unknown site.');
  return extractor(makeCtx(), url, format);
}

async function downloadJob(port: Port, jobId: string, items: MediaItem[], signal?: AbortSignal): Promise<void> {
  const post = (msg: Record<string, unknown>) => port.postMessage({ jobId, ...msg });
  const files: OutFile[] = [];
  const failures: ExtractorError[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const filename = sanitizeFilename(item.filename);
    post({ type: 'progress', label: `Downloading ${i + 1} of ${items.length}…`, percent: Math.round((i / items.length) * 100) });
    try {
    if (item.mux) {
      const out = await runMuxItem(item, `${jobId}:${i}`, signal, (label, percent) => {
        post({
          type: 'progress',
          label: `${label} (${i + 1} of ${items.length})`,
          percent: percent === null ? null : Math.round(((i + percent / 100) / items.length) * 100),
        });
      });
      files.push({ name: filename, kind: item.kind, size: out.size, base64: out.base64, savedExternally: out.savedExternally });
      continue;
    }
    const res = await fetch(item.url, { credentials: 'include', signal }).catch(() => {
      if (signal?.aborted) throw new ExtractorError('cancelled', 'Download cancelled.');
      throw new ExtractorError('extractor_broken', "The extractor couldn't reach the media file. Try again later.");
    });
    if (res.status === 401 || res.status === 403) {
      throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
    }
    if (!res.ok) {
      throw new ExtractorError('private_or_unavailable', 'This post is private, deleted, or unavailable in this region.');
    }
    const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
    if (ctype.includes('text/html') || ctype.includes('mpegurl')) {
      throw new ExtractorError('manifest_not_media', 'The source returned a streaming playlist (.m3u8), not a video file.');
    }
    const total = Number(res.headers.get('content-length') ?? 0);
    if (total > DOWNLOADS_API_THRESHOLD) {
      await res.body?.cancel().catch(() => {});
      try {
        const id = await browser.downloads.download({ url: item.url, filename, saveAs: false, conflictAction: 'uniquify' });
        await downloadsComplete(id);
        const found = await browser.downloads.search({ id });
        files.push({ name: filename, kind: item.kind, size: found[0]?.fileSize || total, savedExternally: true });
      } catch {
        throw new ExtractorError('extractor_broken', 'The browser download failed. Try again.');
      }
      continue;
    }
    if (!res.body) throw new ExtractorError('empty_output', 'The extractor produced an empty file.');
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.length;
      if (received > MAX_BLOB_BYTES) {
        throw new ExtractorError('file_too_large', 'A file exceeded the 150 MB in-browser limit. Use fewer/smaller items.');
      }
      chunks.push(value);
      if (total > 0) {
        post({ type: 'progress', label: `Downloading ${i + 1} of ${items.length}…`, percent: Math.round(((i + received / total) / items.length) * 100) });
      }
    }
    const buf = new Uint8Array(received);
    let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.length; }
    const sniff = sniffKind(buf.subarray(0, 512));
    if (sniff === 'manifest') throw new ExtractorError('manifest_not_media', 'The source returned a streaming playlist (.m3u8), not a video file.');
    if (sniff === 'html') throw new ExtractorError('output_not_media', "The extractor produced a file that isn't playable media.");
    if (sniff === 'empty') throw new ExtractorError('empty_output', 'The extractor produced an empty file.');
    // ArrayBuffers degrade to {} through polyfill port messaging, so blobs
    // travel as base64 strings. >50 MB files use the downloads API above.
    files.push({ name: filename, kind: item.kind, size: buf.length, base64: toBase64(buf) });
    } catch (e) {
      if (e instanceof ExtractorError && e.code === 'cancelled') throw e;
      // One bad item (expired URL, hotlink 403) must not sink the whole
      // carousel — keep the items that did download.
      failures.push(e instanceof ExtractorError ? e : new ExtractorError('extractor_broken', "The extractor couldn't reach a media file. Try again later."));
    }
  }
  if (!files.length && failures.length) throw failures[0];
  port.postMessage({ type: 'done', jobId, files });
}

async function runJob(port: Port, jobId: string, site: SiteId, url: string, signal?: AbortSignal, format?: string): Promise<void> {
  port.postMessage({ type: 'progress', jobId, label: 'Reading the post…' });
  const items = await extractItems(site, url, format);
  await downloadJob(port, jobId, items, signal);
}

function validItems(v: unknown): MediaItem[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 500) return null;
  const out: MediaItem[] = [];
  for (const raw of v) {
    const it = raw as Partial<MediaItem> & { name?: unknown };
    const filename = typeof it?.filename === 'string' ? it.filename : typeof it?.name === 'string' ? it.name : null;
    if (typeof it?.url !== 'string' || !it.url.startsWith('http') || !filename || typeof it.kind !== 'string') return null;
    out.push({
      url: it.url,
      filename,
      kind: it.kind as MediaItem['kind'],
      ...(it.mux === 'dash' || it.mux === 'hls' || it.mux === 'files' ? { mux: it.mux } : {}),
      ...(typeof it.audioUrl === 'string' && it.audioUrl.startsWith('http') ? { audioUrl: it.audioUrl } : {}),
    });
  }
  return out;
}

const controllers = new Map<string, AbortController>();

browser.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith('mx-')) return;
  port.onDisconnect.addListener(() => {
    const jobId = port.name.slice(3);
    controllers.get(jobId)?.abort();
    controllers.delete(jobId);
  });
  port.onMessage.addListener((msg: unknown) => {
    const m = msg as { type?: string; jobId?: string; site?: SiteId; url?: string; format?: string; items?: unknown };
    if (m.type !== 'extract' && m.type !== 'preview' && m.type !== 'download') return;
    if (!m.jobId) return;
    if (m.type !== 'download' && (!m.site || !m.url)) return;
    const ac = new AbortController();
    controllers.set(m.jobId, ac);
    const job: Promise<void> =
      m.type === 'preview'
        ? (async () => {
            port.postMessage({ type: 'progress', jobId: m.jobId, label: 'Reading the post…' });
            const items = await extractItems(m.site as SiteId, m.url as string, m.format);
            const preview = items.map((i) => ({
              name: sanitizeFilename(i.filename),
              kind: i.kind,
              url: i.url,
              ...(i.mux ? { mux: i.mux } : {}),
              ...(i.audioUrl ? { audioUrl: i.audioUrl } : {}),
            }));
            port.postMessage({ type: 'preview', jobId: m.jobId, items: preview });
          })()
        : m.type === 'download'
          ? (async () => {
              const items = validItems(m.items);
              if (!items) throw new ExtractorError('extractor_broken', 'Nothing selected to download.');
              await downloadJob(port, m.jobId as string, items, ac.signal);
            })()
          : runJob(port, m.jobId, m.site as SiteId, m.url as string, ac.signal, m.format);
    void job
      .finally(() => controllers.delete(m.jobId as string))
      .catch((e: unknown) => {
      const code = e instanceof ExtractorError ? e.code : 'extractor_broken';
      const message = e instanceof Error ? e.message : 'Extraction failed.';
      try {
        port.postMessage({ type: 'error', jobId: m.jobId, code, message });
      } catch { /* port closed */ }
    });
  });
});

browser.runtime.onMessage.addListener((msg: unknown) => {
  const m = msg as { type?: string; jobId?: string; label?: string; percent?: number | null };
  if (m?.type === 'mx:mux-progress') {
    muxProgressCbs.get(m.jobId ?? '')?.(m.label ?? 'Muxing video…', typeof m.percent === 'number' ? m.percent : null);
    return;
  }
  if (m?.type === 'mx:ping') {
    return Promise.resolve({
      version: browser.runtime.getManifest().version,
      build: __MX_BUILD__,
      hasYoutube: __MX_YOUTUBE__ === true,
    });
  }
  return undefined;
});
