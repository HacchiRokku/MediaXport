import { FFmpeg } from '@ffmpeg/ffmpeg';
import { replaceExt } from './download';
import type { ConvertResult, ProgressFn } from './types';

// ffmpeg.wasm (single-thread core, self-hosted under /ffmpeg/) converts
// GIF/WebM/MOV->MP4 and WAV/AAC->MP3 entirely in memory. The core is ~31 MB on disk
// but only fetched on first media conversion. Files are copied into
// MEMFS, so large inputs cost roughly 2-3x their size in RAM.
const MAX_BYTES = 150 * 1024 * 1024;

let ffmpeg: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
let logTail: string[] = [];
let progressCb: ProgressFn | null = null;
let durationSec = 0;

function formatProcessed(us: number) {
  const total = Math.floor(us / 1_000_000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return h > 0 ? `${h}:${mm}:${String(s).padStart(2, '0')}` : `${mm}:${String(s).padStart(2, '0')}`;
}

async function getFFmpeg() {
  if (ffmpeg) return ffmpeg;
  loadPromise ??= (async () => {
    const instance = new FFmpeg();
    instance.on('progress', ({ progress, time }) => {
      if (!progressCb) return;
      // `progress` is 0 forever when the container has no duration header
      // (MediaRecorder / compressor-site WebMs) — the bar looks frozen while
      // encoding runs. `time` (microseconds processed) always advances:
      // derive % from it when duration is known, else show processed time
      // with an indeterminate bar so movement is visible.
      if (durationSec > 0 && time > 0) {
        progressCb(Math.min(100, Math.round((time / (durationSec * 1_000_000)) * 100)));
      } else if (Number.isFinite(progress) && progress > 0) {
        progressCb(Math.min(100, Math.round(progress * 100)));
      } else {
        progressCb(null, time > 0 ? `Converting… ${formatProcessed(time)} processed` : undefined);
      }
    });
    instance.on('log', ({ message }) => {
      logTail.push(message);
      if (logTail.length > 200) logTail.splice(0, logTail.length - 200);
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
  kind: 'gif' | 'webm' | 'mov' | 'wav' | 'aac' | 'm4a',
  onProgress: ProgressFn,
): Promise<ConvertResult> {
  if (file.size > MAX_BYTES) {
    throw new Error(`File is ${Math.round(file.size / 1024 / 1024)} MB — the in-browser limit is 150 MB.`);
  }
  onProgress(null, 'Loading the media engine (first use only, ~40 MB)…');
  progressCb = onProgress;
  const ff = await getFFmpeg();
  const input = `input.${kind}`;
  const isAudio = kind === 'wav' || kind === 'aac' || kind === 'm4a';
  const output = isAudio ? 'output.mp3' : 'output.mp4';
  // Deletes must run while the worker is still alive, so remember the
  // failure, clean up in `finally`, then terminate the wedged instance.
  let result: ConvertResult | null = null;
  let failure: unknown = null;
  try {
    await ff.writeFile(input, new Uint8Array(await file.arrayBuffer()));
    durationSec = 0;
    try {
      const probeCode = await ff.ffprobe([
        '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', input, '-o', 'probe.txt',
      ]);
      if (probeCode === 0) {
        const data = await ff.readFile('probe.txt');
        const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
        durationSec = parseFloat(text) || 0;
      }
      await ff.deleteFile('probe.txt').catch(() => {});
    } catch {
      durationSec = 0;
    }
    const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';
    const args =
      kind === 'gif'
        ? ['-i', input, '-vf', `fps=30,${even}`, '-c:v', 'libx264', '-movflags', '+faststart', output]
        : isAudio
          ? ['-i', input, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', output]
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
      type: isAudio ? 'audio/mpeg' : 'video/mp4',
    });
    result = { blob, filename: replaceExt(file.name, isAudio ? 'mp3' : 'mp4') };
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
