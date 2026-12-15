import { useEffect, useRef, useState } from 'react';
import { formatBytes, saveBlob } from '../lib/download';
import {
  ERROR_MESSAGES,
  createJob,
  deleteJob,
  extractorConfigured,
  forgetBrowserLogin,
  jobArchiveUrl,
  jobFileUrl,
  pollBrowserLogin,
  pollJob,
  probeBrowserLogin,
  setServerOverride,
  startBrowserLogin,
  validateSiteUrl,
  type DownloadConfig,
} from '../lib/extractor';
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
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const extJobIdRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const [previewItems, setPreviewItems] = useState<PreviewItem[]>([]);
  const [serverDraft, setServerDraft] = useState('');
  const [browserLoginAvailable, setBrowserLoginAvailable] = useState<boolean | null>(null);
  const [authId, setAuthId] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const authIdRef = useRef<string | null>(null);
  const authTimerRef = useRef<number | null>(null);
  const extInfo = extInfoProp;

  const busy = phase === 'submitting' || phase === 'queued' || phase === 'running';

  useEffect(() => {
    mountedRef.current = true;
    if (extractorConfigured) {
      void probeBrowserLogin().then((v) => {
        if (mountedRef.current) setBrowserLoginAvailable(v);
      });
    }
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (authTimerRef.current !== null) window.clearTimeout(authTimerRef.current);
      if (jobIdRef.current) deleteJob(jobIdRef.current, true);
      if (authIdRef.current) forgetBrowserLogin(authIdRef.current, true);
      if (extJobIdRef.current) cancelExtensionJob(extJobIdRef.current);
    };
  }, []);

  function stopAuthPolling() {
    if (authTimerRef.current !== null) {
      window.clearTimeout(authTimerRef.current);
      authTimerRef.current = null;
    }
  }

  function scheduleAuthPoll(id: string) {
    stopAuthPolling();
    authTimerRef.current = window.setTimeout(() => void tickAuth(id), 1500);
  }

  async function tickAuth(id: string) {
    if (!mountedRef.current) return;
    try {
      const st = await pollBrowserLogin(id);
      if (!mountedRef.current) return;
      setAuthStatus(st.status);
      if (st.status === 'authorized') return;
      if (st.status === 'expired' || st.status === 'closed') {
        authIdRef.current = null;
        setAuthId(null);
        return;
      }
      scheduleAuthPoll(id);
    } catch {
      if (!mountedRef.current) return;
      setAuthStatus('expired');
      authIdRef.current = null;
      setAuthId(null);
    }
  }

  async function startLogin() {
    setError(null);
    try {
      const s = await startBrowserLogin(config.site);
      if (!mountedRef.current) {
        forgetBrowserLogin(s.authSessionId, true);
        return;
      }
      authIdRef.current = s.authSessionId;
      setAuthId(s.authSessionId);
      setAuthStatus('pending');
      scheduleAuthPoll(s.authSessionId);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : 'Could not start browser login.');
    }
  }

  function forgetLogin() {
    stopAuthPolling();
    if (authIdRef.current) forgetBrowserLogin(authIdRef.current);
    authIdRef.current = null;
    setAuthId(null);
    setAuthStatus(null);
  }

  function stopPolling() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function schedulePoll(id: string, attempt: number) {
    const delay = attempt < 10 ? 1000 : 1500;
    timerRef.current = window.setTimeout(() => void tick(id, attempt + 1), delay);
  }

  async function tick(id: string, attempt: number) {
    if (!mountedRef.current) return;
    try {
      const st = await pollJob(id);
      if (!mountedRef.current || id !== jobIdRef.current) return;
      setProgress(st.progress);
      if (st.status === 'done') {
        setFiles(st.files.map((f) => ({ name: f.name, size: f.size, kind: f.kind, url: jobFileUrl(id, f.name) })));
        setPhase('done');
        return;
      }
      if (st.status === 'error') {
        const code = st.error?.code ?? 'internal';
        setError(st.error?.message ?? ERROR_MESSAGES[code] ?? 'Download failed.');
        setPhase('error');
        return;
      }
      setPhase(st.status);
      schedulePoll(id, attempt);
    } catch (e) {
      if (!mountedRef.current || id !== jobIdRef.current) return;
      // One transient failure (Wi-Fi blip, tunnel hiccup) must not strand a
      // job that is still running fine server-side: retry a few polls.
      if (attempt < 4) {
        schedulePoll(id, attempt);
        return;
      }
      setError(e instanceof Error ? e.message : 'Could not reach the extractor server.');
      setPhase('error');
    }
  }

  function failWith(e: unknown) {
    if (!mountedRef.current) return;
    const code = (e as { code?: string }).code;
    const message = e instanceof Error ? e.message : 'Download failed.';
    setError(code && ERROR_MESSAGES[code] && code !== 'rate_limited' ? ERROR_MESSAGES[code] : message);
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
    if (jobIdRef.current) deleteJob(jobIdRef.current, true);
    jobIdRef.current = null;
    setJobId(null);
    if (extJobIdRef.current) cancelExtensionJob(extJobIdRef.current);
    extJobIdRef.current = null;
    stopPolling();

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
          const code = (e as { code?: string }).code;
          if (!(config.site === 'youtube' && code === 'unsupported' && extractorConfigured)) throw e;
          // Extension lane can't do YouTube yet — fall through to the server lane below.
        }
      }
      if (config.site === 'youtube' && ext && !ext.hasYoutube && !extractorConfigured) {
        setError('YouTube downloading is in the full extension build — install it from GitHub Releases (store builds exclude YouTube).');
        setPhase('error');
        return;
      }

      if (config.site === 'twitter') {
        try {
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
        } catch (e) {
          if (!extractorConfigured) throw e;
          // fxtwitter can't do this post (e.g. private) — the server lane
          // with a browser-login session still can. Fall through.
        }
      }

      if (!extractorConfigured) {
        setError('Install the mediaxport extension to download from this site (or run the local extractor server — see README).');
        setPhase('error');
        return;
      }

      const useAuth = Boolean(authId && authStatus === 'authorized');
      const id = await createJob(config.site, config.format, normalized, useAuth ? authId! : undefined);
      if (!mountedRef.current) {
        deleteJob(id, true);
        return;
      }
      jobIdRef.current = id;
      setJobId(id);
      setPhase('queued');
      schedulePoll(id, 0);
    } catch (err) {
      failWith(err);
    }
  }

  async function cancel() {
    stopPolling();
    if (extJobIdRef.current) cancelExtensionJob(extJobIdRef.current);
    extJobIdRef.current = null;
    if (jobIdRef.current) deleteJob(jobIdRef.current);
    jobIdRef.current = null;
    setJobId(null);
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
        chosen.map((i) => ({ name: i.name, kind: i.kind, url: i.url })),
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
  const allUrls = files.length > 0 && files.every((f) => f.url);
  const selectedCount = previewItems.filter((i) => i.selected).length;

  return (
    <div>
      <p className="mb-4 border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-400">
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
          className="min-w-0 flex-1 border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-white placeholder:text-zinc-400 focus:border-white focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={busy}
          className="bg-white px-5 py-2.5 font-bold text-black hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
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

      {!extInfo && !extractorConfigured && config.site !== 'twitter' && (
        <p className="mt-3 text-xs text-zinc-400">
          Install the mediaxport extension (Chrome Web Store / Firefox AMO, or the full build from{' '}
          <a className="underline underline-offset-4 hover:text-white" href="https://github.com/HacchiRokku/MediaXport/releases">
            GitHub Releases
          </a>
          ) to download from this site. X/Twitter works without it.
        </p>
      )}

      {!extInfo && (
        <form
          className="mt-2 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            setServerOverride(serverDraft.trim());
            window.location.reload();
          }}
        >
          <label htmlFor="mx-server-url" className="sr-only">
            Extractor server URL
          </label>
          <input
            id="mx-server-url"
            type="url"
            value={serverDraft}
            onChange={(e) => setServerDraft(e.target.value)}
            placeholder="Extractor server URL — paste a tunnel URL here (empty + save resets)"
            className="min-w-0 flex-1 border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-white"
          />
          <button
            type="submit"
            className="border border-zinc-700 px-3 py-2 text-sm font-bold text-white hover:border-white focus-visible:outline-2 focus-visible:outline-white"
          >
            Use server
          </button>
        </form>
      )}

      {!extInfo && extractorConfigured && browserLoginAvailable === true && (
        <div className="mt-4 border border-zinc-800 bg-zinc-950 px-3 py-3">
          {authStatus === 'authorized' ? (
            <p className="text-sm text-emerald-300">
              Browser login active.{' '}
              <button
                type="button"
                onClick={forgetLogin}
                className="underline decoration-emerald-700 underline-offset-4 hover:text-emerald-200"
              >
                Forget login
              </button>
            </p>
          ) : (
            <>
              <p className="text-sm text-zinc-400">
                Private post? Log in with your browser — a real browser window opens on this
                machine, you log in yourself, and the session is deleted when it closes.
              </p>
              <button
                type="button"
                disabled={busy || authStatus === 'pending'}
                onClick={() => void startLogin()}
                className="mt-2 border border-zinc-600 px-4 py-2 text-sm font-bold text-white hover:border-white disabled:opacity-40"
              >
                {authStatus === 'pending' ? 'Waiting for login in the browser window…' : 'Log in with browser (local only)'}
              </button>
              {authStatus === 'expired' && (
                <span className="ml-3 text-sm text-zinc-400">Login expired — start again.</span>
              )}
            </>
          )}
        </div>
      )}
      {!extInfo && extractorConfigured && browserLoginAvailable === false && (
        <p className="mt-3 text-xs text-zinc-400">
          Browser login requires the extractor running natively on your computer (not Docker) —
          private posts aren&apos;t accessible in this setup. Public posts still work.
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
              className={`h-full bg-white transition-all ${progress === null ? 'w-1/3 animate-pulse' : ''}`}
              style={progress === null ? undefined : { width: `${progress}%` }}
            />
          </div>
          <p className="mt-2 text-sm text-zinc-400">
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
              className="bg-white px-4 py-2 text-sm font-bold text-black hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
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
              className="px-3 py-2 text-sm text-zinc-400 hover:text-white"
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
                    <span className="px-2 text-center text-xs text-zinc-400">{item.kind}</span>
                  )}
                  <label className="absolute right-2 top-2 flex items-center gap-1 rounded bg-black/70 px-1.5 py-1 text-xs text-white">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={() =>
                        setPreviewItems((prev) => prev.map((p, j) => (j === idx ? { ...p, selected: !p.selected } : p)))
                      }
                      aria-label={`Select ${item.name}`}
                      className="h-4 w-4 accent-white"
                    />
                    <span aria-hidden="true">✓</span>
                  </label>
                </div>
                <p className="truncate px-2 py-1.5 text-xs font-bold text-white" title={item.name}>
                  {item.name}
                </p>
                <p className="px-2 pb-2 text-xs text-zinc-400">{item.kind}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-4 border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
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
          {files.length > 1 && allUrls && jobId && (
            <a
              href={jobArchiveUrl(jobId)}
              className="mb-3 inline-block bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200"
            >
              Download all (.zip)
            </a>
          )}
          <ul className="space-y-3">
            {files.map((f) => (
              <li
                key={f.name}
                className="flex flex-wrap items-center justify-between gap-3 border border-zinc-800 bg-zinc-950 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate font-bold text-white">{f.name}</p>
                  <p className="text-sm text-zinc-400">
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
                ) : f.url ? (
                  <a href={f.url} className="bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200">
                    Download
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
          {jobId && allUrls && (
            <p className="mt-3 text-xs text-zinc-400">
              Files are kept on the extractor for 30 minutes, then deleted.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
