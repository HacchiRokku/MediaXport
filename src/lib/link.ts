import type { ConvertResult } from './types';

// Link download goes through our proxy (api/fetch.js on Vercel, local
// middleware in `npm run dev`). The proxy streams the file; we sniff its
// real type from magic bytes rather than trusting the URL or headers.
export interface FetchedLink extends ConvertResult {
  mime: string;
  kind: string;
}

const SIGNATURES: Array<{ test: (b: Uint8Array) => boolean; mime: string; ext: string; kind: string }> = [
  { test: (b) => b[0] === 0x89 && b[1] === 0x50, mime: 'image/png', ext: 'png', kind: 'PNG image' },
  { test: (b) => b[0] === 0xff && b[1] === 0xd8, mime: 'image/jpeg', ext: 'jpg', kind: 'JPEG image' },
  { test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46, mime: 'image/gif', ext: 'gif', kind: 'GIF image' },
  { test: (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46, mime: 'application/pdf', ext: 'pdf', kind: 'PDF' },
  { test: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3, mime: 'video/webm', ext: 'webm', kind: 'WebM video' },
  { test: (b) => b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70, mime: 'video/mp4', ext: 'mp4', kind: 'MP4 video' },
  { test: (b) => b[0] === 0x50 && b[1] === 0x4b, mime: 'application/zip', ext: 'zip', kind: 'ZIP/Office file' },
];

export async function sniffKind(blob: Blob): Promise<{ mime: string; ext: string; kind: string }> {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  if (head.length >= 12 && new TextDecoder().decode(head.slice(8, 12)) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp', kind: 'WebP image' };
  }
  const hit = SIGNATURES.find((s) => s.test(head));
  if (hit) return { mime: hit.mime, ext: hit.ext, kind: hit.kind };
  return { mime: blob.type || 'application/octet-stream', ext: '', kind: 'File' };
}

function filenameFromDisposition(header: string | null, url: string) {
  const match = header?.match(/filename="?([^"]+)"?/i);
  if (match?.[1]) return match[1].replace(/[\\/:*?"<>|]+/g, '_');
  try {
    const base = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    return base.replace(/[\\/:*?"<>|]+/g, '_') || 'download';
  } catch {
    return 'download';
  }
}

export async function fetchViaProxy(url: string): Promise<FetchedLink> {
  const res = await fetch('/api/fetch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch { /* non-JSON error (e.g. static preview without the Function) */ }
    if (res.status === 404) {
      message = 'Link download needs the proxy server — run `npm run dev` locally or deploy to Vercel.';
    }
    throw new Error(message);
  }
  const blob = await res.blob();
  const { mime, ext, kind } = await sniffKind(blob);
  let filename = filenameFromDisposition(res.headers.get('content-disposition'), url);
  if (ext && !filename.includes('.')) filename = `${filename}.${ext}`;
  const typed = blob.type && blob.type !== 'application/octet-stream' ? blob : new Blob([blob], { type: mime });
  return { blob: typed, filename, mime, kind };
}
