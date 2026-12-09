import { FFmpeg } from '@ffmpeg/ffmpeg';
import { replaceExt } from './download';
import type { ConvertResult, ProgressFn } from './types';

// ffmpeg.wasm (single-thread core, self-hosted under /ffmpeg/) converts
// GIF->MP4 and WebM->MP4 entirely in memory. The core is ~31 MB on disk
// but only fetched on first media conversion. Files are copied into
// MEMFS, so large inputs cost roughly 2-3x their size in RAM.
const MAX_BYTES = 150 * 1024 * 1024;

let ffmpeg: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
let logTail: string[] = [];
let progressCb: ProgressFn | null = null;

async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  loadPromise ??= (async () => {
    const instance = new FFmpeg();
    instance.on('progress', ({ progress }) => {
      if (Number.isFinite(progress)) progressCb?.(Math.round(progress * 100));
    });
    instance.on('log', ({ message }) => {
      logTail.push(message);
      console.debug('[ffmpeg]', message);
    });
    await instance.load({
      coreURL: '/ffmpeg/ffmpeg-core.js',
      wasmURL: '/ffmpeg/ffmpeg-core.wasm',
      workerURL: '/ffmpeg/worker.js',
    });
    ffmpeg = instance;
    return instance;
  })();
  try {
    return await loadPromise;
  } catch (e) {
    loadPromise = null;
    throw e;
  }
}

function hintFor(logs: string): string | null {
  if (/divisible by 2/i.test(logs)) return 'odd video dimensions (auto-adjusted on retry)';
  if (/memory|allocate/i.test(logs)) return 'ran out of memory — try a shorter/smaller file';
  if (/Decoder .* not found|could not find codec|Invalid data|pixel format/i.test(logs)) {
    return 'codec the in-browser engine can\'t read — try a VP8/VP9 WebM, or convert on a desktop';
  }
  return null;
}

export async function convertMedia(
  file: File,
  kind: 'gif' | 'webm',
  onProgress: ProgressFn,
): Promise<ConvertResult> {
  if (file.size > MAX_BYTES) {
    throw new Error(`File is ${Math.round(file.size / 1024 / 1024)} MB — the in-browser limit is 150 MB.`);
  }
  onProgress(null, 'Loading the video engine (first use only, ~40 MB)…');
  progressCb = onProgress;
  const ff = await getFFmpeg();
  const input = `input.${kind}`;
  const output = 'output.mp4';
  // Deletes must run while the worker is still alive, so remember the
  // failure, clean up in `finally`, then terminate the wedged instance.
  let result: ConvertResult | null = null;
  let failure: unknown = null;
  try {
    await ff.writeFile(input, new Uint8Array(await file.arrayBuffer()));
    const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';
    const args =
      kind === 'gif'
        ? ['-i', input, '-vf', `fps=30,${even}`, '-c:v', 'libx264', '-movflags', '+faststart', output]
        : ['-i', input, '-vf', even, '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', output];
    logTail = [];
    const code = await ff.exec(args);
    if (code !== 0) {
      const joined = logTail.join('\n');
      const tail = logTail.filter((l) => l.trim()).slice(-4).join(' · ');
      const hint = hintFor(joined);
      throw new Error(`FFmpeg failed (exit ${code})${tail ? `: ${tail}` : ''}${hint ? ` — ${hint}` : ''}`);
    }
    const data = await ff.readFile(output);
    if (typeof data === 'string') throw new Error('Unexpected ffmpeg output');
    const blob = new Blob([data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer], {
      type: 'video/mp4',
    });
    result = { blob, filename: replaceExt(file.name, 'mp4') };
  } catch (e) {
    failure = e;
  } finally {
    await ff.deleteFile(input).catch(() => {});
    await ff.deleteFile(output).catch(() => {});
  }
  if (failure) {
    ff.terminate();
    ffmpeg = null;
    loadPromise = null;
    throw failure;
  }
  return result!;
}
