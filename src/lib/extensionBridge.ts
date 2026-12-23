import type { SiteId } from './extractor';

export interface ExtInfo {
  version: string;
  build: string;
  hasYoutube: boolean;
}

declare global {
  interface Window {
    __mediaxportExt?: ExtInfo;
  }
}

export interface ExtFile {
  name: string;
  size: number;
  kind: string;
  blob?: Blob;
  savedExternally?: boolean;
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

function mimeFor(name: string): string {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function probeExtensionSync(): ExtInfo | null {
  return window.__mediaxportExt ?? null;
}

export function parseExtInfoDetail(detail: unknown): ExtInfo | null {
  if (typeof detail === 'string') {
    try {
      const parsed = JSON.parse(detail) as ExtInfo;
      return parsed && typeof parsed.version === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }
  if (detail && typeof detail === 'object' && typeof (detail as ExtInfo).version === 'string') {
    return detail as ExtInfo;
  }
  return null;
}

export function probeExtension(timeoutMs = 2500): Promise<ExtInfo | null> {
  const existing = probeExtensionSync();
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener('mediaxport:ext-ready', onReady);
      resolve(probeExtensionSync());
    }, timeoutMs);
    const onReady = (e: Event) => {
      const parsed = parseExtInfoDetail((e as CustomEvent).detail) ?? probeExtensionSync();
      if (!parsed) return;
      window.clearTimeout(timer);
      resolve(parsed);
    };
    window.addEventListener('mediaxport:ext-ready', onReady);
    // The bridge may have fired before the page started listening; ping it.
    window.dispatchEvent(new CustomEvent('mediaxport:ext-ping'));
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('mediaxport:ext-ping')), 600);
  });
}

interface BridgeDoneFile {
  name: string;
  kind: string;
  size: number;
  base64?: string;
  savedExternally?: boolean;
}

function base64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes.buffer as ArrayBuffer], { type: mime });
}

export interface ExtPreviewItem {
  name: string;
  kind: string;
  url: string;
  /** Streaming/adaptive source the extension muxes during download. */
  mux?: 'dash' | 'hls' | 'files';
  /** Second whole-file track (audio) for mux:'files' items. */
  audioUrl?: string;
}

type ExtRequestResult =
  | { type: 'done'; files: ExtFile[] }
  | { type: 'preview'; items: ExtPreviewItem[] };

function requestExt(
  pageType: 'mx:extract' | 'mx:preview' | 'mx:download',
  payload: { site?: SiteId; url?: string; format?: string; items?: ExtPreviewItem[] },
  onProgress: (label: string, percent: number | null) => void,
  jobId: string = crypto.randomUUID(),
): Promise<ExtRequestResult> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Extension timed out (10 minutes).'));
    }, 10 * 60_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', handler);
    };
    const handler = (e: MessageEvent) => {
      if (e.source !== window) return;
      const data = e.data as {
        __mxExt?: boolean;
        type?: string;
        jobId?: string;
        label?: string;
        percent?: number | null;
        code?: string;
        message?: string;
        files?: BridgeDoneFile[];
        items?: ExtPreviewItem[];
      } | null;
      if (!data || data.__mxExt !== true || data.jobId !== jobId) return;
      if (data.type === 'progress') {
        onProgress(data.label ?? 'Working…', data.percent ?? null);
      } else if (data.type === 'preview') {
        cleanup();
        resolve({ type: 'preview', items: data.items ?? [] });
      } else if (data.type === 'done') {
        cleanup();
        resolve({
          type: 'done',
          files: (data.files ?? []).map((f) => ({
            name: f.name,
            kind: f.kind,
            size: f.size,
            savedExternally: f.savedExternally,
            blob: f.base64 ? base64ToBlob(f.base64, mimeFor(f.name)) : undefined,
          })),
        });
      } else if (data.type === 'error') {
        cleanup();
        reject(Object.assign(new Error(data.message ?? 'Extraction failed.'), { code: data.code ?? 'extractor_broken' }));
      }
    };
    window.addEventListener('message', handler);
    window.postMessage({ __mxExt: true, type: pageType, jobId, ...payload }, window.location.origin);
  });
}

export async function extractViaExtension(
  site: SiteId,
  url: string,
  format: string,
  onProgress: (label: string, percent: number | null) => void,
  jobId: string = crypto.randomUUID(),
): Promise<ExtFile[]> {
  const r = await requestExt('mx:extract', { site, url, format }, onProgress, jobId);
  return r.type === 'done' ? r.files : [];
}

/** Extract only: returns the media list for preview, downloads nothing. */
export async function previewViaExtension(
  site: SiteId,
  url: string,
  format: string,
  onProgress: (label: string, percent: number | null) => void,
  jobId: string = crypto.randomUUID(),
): Promise<ExtPreviewItem[]> {
  const r = await requestExt('mx:preview', { site, url, format }, onProgress, jobId);
  return r.type === 'preview' ? r.items : [];
}

/** Download previously previewed items (the page carries the selection). */
export async function downloadViaExtension(
  items: ExtPreviewItem[],
  onProgress: (label: string, percent: number | null) => void,
  jobId: string = crypto.randomUUID(),
): Promise<ExtFile[]> {
  const r = await requestExt('mx:download', { items }, onProgress, jobId);
  return r.type === 'done' ? r.files : [];
}

export function cancelExtensionJob(jobId: string | null): void {
  if (!jobId) return;
  window.postMessage({ __mxExt: true, type: 'mx:cancel', jobId }, window.location.origin);
}
