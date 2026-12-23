import browser from 'webextension-polyfill';
import { muxUrlToMp4 } from './lib/ffmpegRunner';
import { ExtractorError } from './lib/types';

// Chrome offscreen document: hosts the long-running segment downloads +
// FFmpeg mux for Reddit DASH/HLS items, which would outlive a service
// worker's lifetime. The background page delegates here via sendMessage
// and relays mx:mux-progress events to the website job port.

const DOWNLOADS_API_THRESHOLD = 50 * 1024 * 1024;
const controllers = new Map<string, AbortController>();

function toBase64(buf: Uint8Array): string {
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

interface MuxResult {
  size: number;
  base64?: string;
  savedExternally?: boolean;
  error?: { code: string; message: string };
}

async function runMux(jobId: string, url: string, mux: 'dash' | 'hls' | 'files', filename: string, audioUrl?: string, kind?: string): Promise<MuxResult> {
  const ac = new AbortController();
  controllers.set(jobId, ac);
  try {
    const bytes = await muxUrlToMp4(url, mux, (u, init) => fetch(u, init), {
      signal: ac.signal,
      audioUrl,
      audioOnly: kind === 'audio',
      onProgress: (label, percent) => {
        void browser.runtime.sendMessage({ type: 'mx:mux-progress', jobId, label, percent }).catch(() => {});
      },
    });
    if (bytes.length > DOWNLOADS_API_THRESHOLD) {
      const blobUrl = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: 'video/mp4' }));
      try {
        await browser.downloads.download({ url: blobUrl, filename, saveAs: false, conflictAction: 'uniquify' });
      } finally {
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      }
      return { size: bytes.length, savedExternally: true };
    }
    return { size: bytes.length, base64: toBase64(bytes) };
  } catch (e) {
    if (e instanceof ExtractorError) return { size: 0, error: { code: e.code, message: e.message } };
    return { size: 0, error: { code: 'extractor_broken', message: e instanceof Error ? e.message : 'Muxing failed.' } };
  } finally {
    controllers.delete(jobId);
  }
}

browser.runtime.onMessage.addListener((msg: unknown) => {
  const m = msg as { type?: string; jobId?: string; url?: string; mux?: string; filename?: string; audioUrl?: string; kind?: string };
  if (m?.type === 'mx:mux-cancel') {
    controllers.get(m.jobId ?? '')?.abort();
    return;
  }
  if (m?.type !== 'mx:mux-run' || !m.jobId || !m.url || (m.mux !== 'dash' && m.mux !== 'hls' && m.mux !== 'files')) return;
  return runMux(m.jobId, m.url, m.mux, m.filename ?? 'video.mp4', m.audioUrl, m.kind);
});
