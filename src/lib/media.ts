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

async function getFFmpeg(onProgress: ProgressFn) {
  if (ffmpeg) return ffmpeg;
  loadPromise ??= (async () => {
    const instance = new FFmpeg();
    instance.on('progress', ({ progress }) => {
      if (Number.isFinite(progress)) onProgress(Math.round(progress * 100));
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

export async function convertMedia(
  file: File,
  kind: 'gif' | 'webm',
  onProgress: ProgressFn,
): Promise<ConvertResult> {
  if (file.size > MAX_BYTES) {
    throw new Error(`File is ${Math.round(file.size / 1024 / 1024)} MB — the in-browser limit is 150 MB.`);
  }
  onProgress(null, 'Loading the video engine (first use only, ~48 MB)…');
  const ff = await getFFmpeg(onProgress);
  const input = `input.${kind}`;
  const output = 'output.mp4';
  await ff.writeFile(input, new Uint8Array(await file.arrayBuffer()));
  try {
    const args =
      kind === 'gif'
        ? ['-i', input, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-movflags', '+faststart', output]
        : ['-i', input, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', output];
    await ff.exec(args);
    const data = await ff.readFile(output);
    if (typeof data === 'string') throw new Error('Unexpected ffmpeg output');
    const blob = new Blob([data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer], {
      type: 'video/mp4',
    });
    return { blob, filename: replaceExt(file.name, 'mp4') };
  } finally {
    await ff.deleteFile(input).catch(() => {});
    await ff.deleteFile(output).catch(() => {});
  }
}
