import { useEffect, useRef, useState } from 'react';
import { formatBytes, saveBlob } from '../lib/download';
import { ERROR_MESSAGES, validateSiteUrl, type DownloadConfig } from '../lib/extractor';
import {
  cancelExtensionJob,
  downloadViaExtension,
  previewViaExtension,
  probeExtension,
  type ExtInfo,
  type ExtPreviewItem,
} from '../lib/extensionBridge';
import { extractXDirect } from '../lib/xDirect';
import { createZipStore } from '../lib/zip';

interface Props {
  config: DownloadConfig;
  extInfo?: ExtInfo | null;
}

type Phase = 'idle' | 'submitting' | 'queued' | 'running' | 'preview' | 'done' | 'error';

interface PreviewItem extends ExtPreviewItem {
  selected: boolean;
}

interface PanelFile {
  name: string;
  size: number;
  kind: string;
  blob?: Blob;
  url?: string;
  savedExternally?: boolean;
}

export function DownloadPanel({ config, extInfo: extInfoProp }: Props) {
  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [files, setFiles] = useState<PanelFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const extJobIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const [previewItems, setPreviewItems] = useState<PreviewItem[]>([]);
  const extInfo = extInfoProp;

  const busy = phase === 'submitting' || phase === 'queued' || phase === 'running';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (extJobIdRef.current) cancelExtensionJob(extJobIdRef.current);
    };
  }, []);

  function failWith(e: unknown) {
    if (!mountedRef.current) return;
    const code = (e as { code?: string }).code;
    const message = e instanceof Error ? e.message : 'Download failed.';
    // Extension errors carry specific messages — show them as-is instead of
    // flattening to the generic map (which exists for code-only failures).
    setError(e instanceof Error && code ? message : code ? ERROR_MESSAGES[code] ?? message : message);
    setPhase('error');
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setFiles([]);
    setPreviewItems([]);
    setProgress(null);
    setProgressLabel(null);
    if (extJobIdRef.current) cancelExtensionJob(extJobIdRef.current);
    extJobIdRef.current = null;

    let normalized: string;
    try {
      normalized = validateSiteUrl(url, config.hosts, config.site);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid link.');
      setPhase('error');
      return;
    }

    setPhase('submitting');
    try {
      let ext = extInfo;
      if (ext === undefined) {
        ext = await probeExtension();
      }
      const extCanServe = ext && !(config.site === 'youtube' && !ext.hasYoutube);
      if (ext && extCanServe) {
        const id = crypto.randomUUID();
        extJobIdRef.current = id;
        try {
          const items = await previewViaExtension(config.site, normalized, config.format, (label, pct) => {
            if (!mountedRef.current) return;
            setPhase('running');
            setProgress(pct);
            setProgressLabel(label);
          }, id);
          extJobIdRef.current = null;
          if (!mountedRef.current) return;
          setPreviewItems(items.map((i) => ({ ...i, selected: true })));
          setPhase('preview');
          return;
        } catch (e) {
          extJobIdRef.current = null;
          throw e;
        }
      }
      if (config.site === 'youtube' && ext && !ext.hasYoutube) {
        setError('YouTube downloading is in the full extension build — install it from GitHub Releases (store builds exclude YouTube).');
        setPhase('error');
        return;
      }

      if (config.site === 'twitter') {
        const direct = await extractXDirect(normalized, (label, pct) => {
          if (!mountedRef.current) return;
          setPhase('running');
          setProgress(pct);
          setProgressLabel(label);
        });
        if (!mountedRef.current) return;
        setFiles(direct.map((f) => ({ name: f.name, size: f.size, kind: f.kind, blob: f.blob })));
        setPhase('done');
        return;
      }

      // No extension detected (Twitter's direct path above handles itself):
      // downloads are extension-only now — there is no server lane.
      setError('Install the MediaXport extension to download from this site.');
      setPhase('error');
      return;
    } catch (err) {
      failWith(err);
    }
  }

  async function cancel() {
    if (extJobIdRef.current) cancelExtensionJob(extJobIdRef.current);
    extJobIdRef.current = null;
    setPhase('idle');
    setProgress(null);
    setProgressLabel(null);
    setFiles([]);
    setPreviewItems([]);
  }

  async function downloadSelected() {
    const chosen = previewItems.filter((i) => i.selected);
    if (!chosen.length || busy) return;
    setError(null);
    setPhase('submitting');
    const id = crypto.randomUUID();
    extJobIdRef.current = id;
    try {
      const extFiles = await downloadViaExtension(
        chosen.map((i) => ({
          name: i.name,
          kind: i.kind,
          url: i.url,
          ...(i.mux ? { mux: i.mux } : {}),
          ...(i.audioUrl ? { audioUrl: i.audioUrl } : {}),
        })),
        (label, pct) => {
          if (!mountedRef.current) return;
          setPhase('running');
          setProgress(pct);
          setProgressLabel(label);
        },
        id,
      );
      extJobIdRef.current = null;
      if (!mountedRef.current) return;
      setFiles(extFiles.map((f) => ({ name: f.name, size: f.size, kind: f.kind, blob: f.blob, savedExternally: f.savedExternally })));
      setPreviewItems([]);
      setPhase('done');
    } catch (e) {
      extJobIdRef.current = null;
      failWith(e);
    }
  }

  async function downloadZip() {
    const blobFiles = files.filter((f) => f.blob);
    if (!blobFiles.length) return;
    const entries = await Promise.all(
      blobFiles.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.blob!.arrayBuffer()) })),
    );
    saveBlob(createZipStore(entries), 'mediaxport-download.zip');
  }

  const buttonLabel =
    config.format === 'mp3' ? 'Download MP3' : config.format === 'mp4' ? 'Download MP4' : 'Download';
  const allBlobs = files.length > 0 && files.every((f) => f.blob);
  const selectedCount = previewItems.filter((i) => i.selected).length;

  return (
    <div>
      <p className="mb-4 border border-zinc-800 bg-zinc-950 px-3 py-2 text-justify hyphens-auto text-sm text-zinc-300">
        {config.help}
        {config.beta ? ' Experimental — may break when the site changes.' : ''}
      </p>

      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row">
        <label htmlFor="download-url" className="sr-only">Post link</label>
        <input
          id="download-url"
          type="text"
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={`Paste a ${config.site} post link`}
          disabled={busy}
          className="min-w-0 flex-1 border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-white placeholder:text-zinc-300 focus:border-white focus:outline-none disabled:bg-zinc-900 disabled:text-zinc-400"
        />
        <button
          type="submit"
          disabled={busy}
          className="bg-white px-5 py-2.5 font-bold text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed"
        >
          {busy ? 'Working…' : buttonLabel}
        </button>
        {busy && (
          <button
            type="button"
            onClick={() => void cancel()}
            className="border border-zinc-700 px-4 py-2.5 text-zinc-300 hover:border-zinc-500 hover:text-white"
          >
            Cancel
          </button>
        )}
      </form>

      {!extInfo && config.site !== 'twitter' && (
        <p className="mt-3 text-xs text-zinc-300">
          Install the MediaXport extension (Chrome Web Store / Firefox AMO, or the full build from{' '}
          <a className="underline underline-offset-4 hover:text-white" href="https://github.com/HacchiRokku/MediaXport/releases">
            GitHub Releases
          </a>
          ) to download from this site. X/Twitter works without it.
        </p>
      )}

      {busy && (
        <div className="mt-5">
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ?? undefined}
            aria-label="Download progress"
            className="h-1.5 w-full overflow-hidden bg-zinc-800"
          >
            <div
              className={`h-full bg-[#06A77D] transition-all ${progress === null ? 'w-1/3 animate-pulse' : ''}`}
              style={progress === null ? undefined : { width: `${progress}%` }}
            />
          </div>
          <p className="mt-2 text-sm text-zinc-300">
            {progressLabel ?? (phase === 'queued' ? 'Queued…' : progress !== null ? `Downloading… ${Math.round(progress)}%` : 'Extracting from the source site…')}
          </p>
        </div>
      )}

      {phase === 'preview' && previewItems.length > 0 && (
        <div className="mt-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={selectedCount === 0}
              onClick={() => void downloadSelected()}
              className="bg-white px-4 py-2 text-sm font-bold text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed"
            >
              Download selected ({selectedCount} of {previewItems.length})
            </button>
            <button
              type="button"
              onClick={() => setPreviewItems((prev) => prev.map((i) => ({ ...i, selected: true })))}
              className="border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:border-white"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => setPreviewItems((prev) => prev.map((i) => ({ ...i, selected: false })))}
              className="border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:border-white"
            >
              Select none
            </button>
            <button
              type="button"
              onClick={() => {
                setPreviewItems([]);
                setPhase('idle');
              }}
              className="px-3 py-2 text-sm text-zinc-300 hover:text-white"
            >
              Cancel
            </button>
          </div>
          <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-live="polite">
            {previewItems.map((item, idx) => (
              <li key={`${item.url}-${idx}`} className="border border-zinc-800 bg-zinc-950">
                <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-zinc-900">
                  {item.kind === 'video' ? (
                    <video src={item.url} controls preload="metadata" className="max-h-full w-full object-contain" />
                  ) : item.kind === 'image' ? (
                    <img
                      src={item.url}
                      alt=""
                      loading="lazy"
                      className="max-h-full w-full object-cover"
                      onError={(e) => {
                        e.currentTarget.style.visibility = 'hidden';
                      }}
                    />
                  ) : (
                    <span className="px-2 text-center text-xs text-zinc-300">{item.kind}</span>
                  )}
                  <label className="absolute right-2 top-2 border border-zinc-800 bg-black p-1.5">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={() =>
                        setPreviewItems((prev) => prev.map((p, j) => (j === idx ? { ...p, selected: !p.selected } : p)))
                      }
                      aria-label={`Select ${item.name}`}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className="flex h-4 w-4 items-center justify-center border border-zinc-600 bg-zinc-950 text-[10px] font-bold leading-none text-transparent peer-checked:border-[#06A77D] peer-checked:bg-[#06A77D] peer-checked:text-black peer-focus-visible:ring-2 peer-focus-visible:ring-[#06A77D]"
                    >
                      ✓
                    </span>
                  </label>
                </div>
                <p className="truncate px-2 py-1.5 text-xs font-bold text-white" title={item.name}>
                  {item.name}
                </p>
                <p className="px-2 pb-2 text-xs text-zinc-300">{item.kind}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-4 border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-200">
          {error}
        </div>
      )}

      {phase === 'done' && files.length > 0 && (
        <div className="mt-6">
          {files.length > 1 && allBlobs && (
            <button
              type="button"
              onClick={() => void downloadZip()}
              className="mb-3 inline-block bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200"
            >
              Download all (.zip)
            </button>
          )}
          <ul className="space-y-3">
            {files.map((f) => (
              <li
                key={f.name}
                className="flex flex-wrap items-center justify-between gap-3 border border-zinc-800 bg-zinc-950 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate font-bold text-white">{f.name}</p>
                  <p className="text-sm text-zinc-300">
                    {f.kind} · {formatBytes(f.size)}
                    {f.savedExternally ? ' · saved by the extension to your Downloads folder' : ''}
                  </p>
                </div>
                {f.blob ? (
                  <button
                    type="button"
                    onClick={() => saveBlob(f.blob!, f.name)}
                    className="bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200"
                  >
                    Download
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
