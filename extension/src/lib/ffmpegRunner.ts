import { FFmpeg } from '@ffmpeg/ffmpeg';
import browser from 'webextension-polyfill';
import { fetchTracks, fetchWholeFile, parseMpd, resolveHlsPlan, type FetchFn, type MuxPlan } from './mux';
import { ExtractorError } from './types';

// FFmpeg singleton (Project516 single-thread core, self-hosted under
// ffmpeg/) stream-copy muxes downloaded DASH/HLS tracks into one MP4.
// Runs in the Chrome offscreen document or the Firefox background page —
// never in the Chrome service worker when an offscreen doc is available,
// because SWs get terminated during long jobs.

let instance: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;

async function getFFmpeg(): Promise<FFmpeg> {
  if (instance) return instance;
  loadPromise ??= (async () => {
    const ff = new FFmpeg();
    const base = browser.runtime.getURL('ffmpeg/');
    await ff.load({
      // classWorkerURL resolves against this bundle's URL (dist root), so the
      // copied ffmpeg/ folder next to it is found in offscreen + Firefox page.
      classWorkerURL: 'ffmpeg/worker.js',
      coreURL: `${base}ffmpeg-core.js`,
      wasmURL: `${base}ffmpeg-core.wasm`,
      workerURL: `${base}worker.js`,
    });
    instance = ff;
    return ff;
  })();
  try {
    return await loadPromise;
  } catch (e) {
    loadPromise = null;
    throw e;
  }
}

function terminate() {
  instance?.terminate();
  instance = null;
  loadPromise = null;
}

interface Tracks {
  video: Uint8Array;
  audio?: Uint8Array;
}

async function execWith(tracks: Tracks, reencode: boolean, signal?: AbortSignal): Promise<Uint8Array> {
  const ff = await getFFmpeg();
  const onAbort = () => terminate();
  signal?.addEventListener('abort', onAbort, { once: true });
  const inputs = tracks.audio ? ['aud.m4s', 'vid.m4s'] : ['vid.m4s'];
  try {
    await ff.writeFile('vid.m4s', tracks.video);
    if (tracks.audio) await ff.writeFile('aud.m4s', tracks.audio);
    const tail = ['-movflags', '+faststart', 'out.mp4'];
    const args = reencode
      ? [
          ...inputs.flatMap((f) => ['-i', f]),
          '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
          '-c:v', 'libx264', ...(tracks.audio ? ['-c:a', 'aac'] : []), ...tail,
        ]
      : [...inputs.flatMap((f) => ['-i', f]), '-c', 'copy', ...tail];
    const code = await ff.exec(args);
    if (code !== 0) throw new Error(`ffmpeg exit ${code}`);
    const data = await ff.readFile('out.mp4');
    if (typeof data === 'string') throw new Error('Unexpected ffmpeg output');
    // Copy out of MEMFS: the view may alias the worker's buffer.
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  } catch (e) {
    // A failed exec can wedge the worker (same recovery as the site's
    // media.ts): drop the instance so the re-encode retry/load starts clean.
    terminate();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    for (const f of [...inputs, 'out.mp4']) await ff.deleteFile(f).catch(() => {});
  }
}

export interface MuxOptions {
  signal?: AbortSignal;
  onProgress?: (label: string, percent: number | null) => void;
  /** Second whole-file track for mux:'files' (audio file URL). */
  audioUrl?: string;
  /** Encode the single audio track to MP3 instead of muxing to MP4. */
  audioOnly?: boolean;
}

async function execAudioMp3(audio: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  const ff = await getFFmpeg();
  const onAbort = () => terminate();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await ff.writeFile('aud.bin', audio);
    const code = await ff.exec(['-i', 'aud.bin', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', 'out.mp3']);
    if (code !== 0) throw new Error(`ffmpeg exit ${code}`);
    const data = await ff.readFile('out.mp3');
    if (typeof data === 'string') throw new Error('Unexpected ffmpeg output');
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  } catch (e) {
    terminate();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    for (const f of ['aud.bin', 'out.mp3']) await ff.deleteFile(f).catch(() => {});
  }
}

export async function muxUrlToMp4(url: string, mux: 'dash' | 'hls' | 'files', fetchFn: FetchFn, opts: MuxOptions = {}): Promise<Uint8Array> {
  const { signal, onProgress, audioUrl, audioOnly } = opts;
  if (mux === 'files') {
    onProgress?.('Downloading media file…', 0);
    const byBytes = (label: string) => (done: number, total: number) =>
      onProgress?.(label, total > 0 ? Math.round((done / total) * 100) : null);
    if (audioOnly) {
      const audio = await fetchWholeFile(url, fetchFn, signal, byBytes('Downloading audio…'));
      onProgress?.('Encoding MP3…', null);
      try {
        return await execAudioMp3(audio, signal);
      } catch {
        if (signal?.aborted) throw new ExtractorError('cancelled', 'Download cancelled.');
        throw new ExtractorError('extractor_broken', "The audio couldn't be converted to MP3. Try again later.");
      }
    }
    const video = await fetchWholeFile(url, fetchFn, signal, byBytes('Downloading video…'));
    const audio = audioUrl ? await fetchWholeFile(audioUrl, fetchFn, signal, byBytes('Downloading audio…')) : undefined;
    onProgress?.('Muxing video…', null);
    try {
      return await execWith({ video, audio }, false, signal);
    } catch {
      if (signal?.aborted) throw new ExtractorError('cancelled', 'Download cancelled.');
      try {
        return await execWith({ video, audio }, true, signal);
      } catch {
        throw new ExtractorError('extractor_broken', "The video couldn't be muxed into an MP4. Try again later.");
      }
    }
  }
  const res = await fetchFn(url, { credentials: 'include', signal });
  if (res.status === 401 || res.status === 403) {
    throw new ExtractorError('login_required', 'This post needs a logged-in session. Open the post logged in in this browser and try again.');
  }
  if (!res.ok) throw new ExtractorError('private_or_unavailable', 'This post is private, deleted, or unavailable in this region.');
  const text = await res.text();
  const plan: MuxPlan = mux === 'dash' ? parseMpd(text, url) : await resolveHlsPlan(fetchFn, text, url, signal);
  const tracks = await fetchTracks(plan, fetchFn, signal, (label, pct) => onProgress?.(label, pct));
  onProgress?.('Muxing video…', null);
  try {
    return await execWith(tracks, false, signal);
  } catch {
    if (signal?.aborted) throw new ExtractorError('cancelled', 'Download cancelled.');
    // Copy can fail when a representation isn't MP4-compatible (e.g. VP9):
    // retry with a real transcode on a fresh FFmpeg instance.
    try {
      return await execWith(tracks, true, signal);
    } catch {
      throw new ExtractorError('extractor_broken', "The video couldn't be muxed into an MP4 — the source stream may have changed. Try again later.");
    }
  }
}
