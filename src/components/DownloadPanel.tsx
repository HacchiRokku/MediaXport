import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { formatBytes } from '../lib/download';
import {
  ERROR_MESSAGES,
  createJob,
  deleteJob,
  extractorConfigured,
  forgetBrowserLogin,
  jobArchiveUrl,
  jobFileUrl,
  parseCookies,
  pollBrowserLogin,
  pollJob,
  probeBrowserLogin,
  startBrowserLogin,
  validateSiteUrl,
  type DownloadConfig,
  type JobFile,
} from '../lib/extractor';

interface Props {
  config: DownloadConfig;
}

type Phase = 'idle' | 'submitting' | 'queued' | 'running' | 'done' | 'error';

export function DownloadPanel({ config }: Props) {
  const [url, setUrl] = useState('');
  const [cookiesText, setCookiesText] = useState('');
  const [cookiesOpen, setCookiesOpen] = useState(
    () => config.cookies === 'recommended' || config.cookies === 'required',
  );
  const [showCookies, setShowCookies] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [files, setFiles] = useState<JobFile[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const cookiesFieldRef = useRef<HTMLTextAreaElement>(null);
  const [browserLoginAvailable, setBrowserLoginAvailable] = useState<boolean | null>(null);
  const [authId, setAuthId] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const authIdRef = useRef<string | null>(null);
  const authTimerRef = useRef<number | null>(null);

  const busy = phase === 'submitting' || phase === 'queued' || phase === 'running';

  const cookieInfo = useMemo(() => {
    if (!cookiesText.trim()) return { summary: null as string | null, error: null as string | null };
    try {
      const s = parseCookies(cookiesText, config.cookieDomains ?? []);
      return { summary: `${s.count} cookies · ${s.domains.join(', ')}`, error: null };
    } catch (e) {
      return { summary: null, error: e instanceof Error ? e.message : 'Invalid cookies' };
    }
  }, [cookiesText, config.cookieDomains]);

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
      if (!mountedRef.current) return;
      setProgress(st.progress);
      if (st.status === 'done') {
        setFiles(st.files);
        setPhase('done');
        return;
      }
      if (st.status === 'error') {
        const code = st.error?.code ?? 'internal';
        setError(ERROR_MESSAGES[code] ?? st.error?.message ?? 'Download failed.');
        setPhase('error');
        if (code === 'login_required') {
          setCookiesOpen(true);
          window.setTimeout(() => cookiesFieldRef.current?.focus(), 50);
        }
        return;
      }
      setPhase(st.status);
      schedulePoll(id, attempt);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : 'Could not reach the extractor server.');
      setPhase('error');
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !extractorConfigured) return;
    setError(null);
    setFiles([]);
    setProgress(null);
    if (jobIdRef.current) deleteJob(jobIdRef.current, true);
    stopPolling();

    let normalized: string;
    try {
      normalized = validateSiteUrl(url, config.hosts, config.site);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid link.');
      setPhase('error');
      return;
    }
    const cookies = cookiesText.trim();
    const useAuth = Boolean(authId && authStatus === 'authorized');
    if (!useAuth && cookies && cookieInfo.error) {
      setError(cookieInfo.error);
      setPhase('error');
      return;
    }

    setPhase('submitting');
    try {
      const id = await createJob(
        config.site,
        config.format,
        normalized,
        useAuth ? '' : cookies,
        useAuth ? authId! : undefined,
      );
      if (!mountedRef.current) {
        deleteJob(id, true);
        return;
      }
      jobIdRef.current = id;
      setJobId(id);
      setPhase('queued');
      schedulePoll(id, 0);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : 'Could not start the download.');
      setPhase('error');
    }
  }

  async function cancel() {
    stopPolling();
    if (jobIdRef.current) deleteJob(jobIdRef.current);
    jobIdRef.current = null;
    setJobId(null);
    setPhase('idle');
    setProgress(null);
    setFiles([]);
  }

  const buttonLabel =
    config.format === 'mp3' ? 'Download MP3' : config.format === 'mp4' ? 'Download MP4' : 'Download';

  return (
    <div>
      <p className="mb-4 border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-400">
        {config.help}
        {config.beta ? ' Experimental — may break when the site changes.' : ''}
      </p>

      {!extractorConfigured && (
        <div role="alert" className="mb-4 border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200">
          The download extractor is not configured on this site yet (missing{' '}
          <code className="text-white">VITE_EXTRACTOR_URL</code>). Set it to your extractor service URL
          (local Docker + tunnel) and rebuild.
        </div>
      )}

      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row">
        <label htmlFor="download-url" className="sr-only">Post link</label>
        <input
          id="download-url"
          type="text"
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={`Paste a ${config.site} post link`}
          disabled={busy || !extractorConfigured}
          className="min-w-0 flex-1 border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-white placeholder:text-zinc-600 focus:border-white focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={busy || !extractorConfigured}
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

      {extractorConfigured && browserLoginAvailable === true && (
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
                Private post? Log in with your browser instead of pasting cookies — a real browser
                window opens on this machine, you log in yourself, and the session is deleted when
                it closes.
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
                <span className="ml-3 text-sm text-zinc-500">Login expired — start again.</span>
              )}
            </>
          )}
        </div>
      )}
      {extractorConfigured && browserLoginAvailable === false && (
        <p className="mt-3 text-xs text-zinc-500">
          Browser login requires the extractor running natively on your computer (not Docker). Use cookies.txt below.
        </p>
      )}

      <div className="mt-4">
        <button
          type="button"
          onClick={() => setCookiesOpen((o) => !o)}
          aria-expanded={cookiesOpen}
          className="text-sm text-zinc-400 underline decoration-zinc-700 underline-offset-4 hover:text-white"
        >
          {cookiesOpen
            ? 'Hide cookies'
            : browserLoginAvailable
              ? 'Advanced: paste cookies.txt instead'
              : 'Private post? Add cookies (optional)'}
          {!browserLoginAvailable && config.cookies === 'recommended' ? ' — often required for this site' : ''}
        </button>
        {cookiesOpen && (
          <div className="mt-3">
            <label htmlFor="download-cookies" className="text-sm text-zinc-400">
              Cookies (cookies.txt contents, Netscape format)
            </label>
            <textarea
              id="download-cookies"
              ref={cookiesFieldRef}
              value={cookiesText}
              onChange={(e) => setCookiesText(e.target.value)}
              disabled={busy}
              rows={5}
              spellCheck={false}
              autoComplete="off"
              data-1p-ignore
              placeholder={'.instagram.com\tTRUE\t/\tTRUE\t1893456000\tname\tvalue'}
              style={{ WebkitTextSecurity: showCookies ? 'none' : 'disc' } as CSSProperties}
              className="mt-1 w-full border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-600 focus:border-white focus:outline-none disabled:opacity-50"
            />
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
              <button
                type="button"
                onClick={() => setShowCookies((s) => !s)}
                className="text-zinc-400 underline decoration-zinc-700 underline-offset-4 hover:text-white"
              >
                {showCookies ? 'Hide' : 'Show'}
              </button>
              {cookiesText && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setCookiesText('')}
                  className="text-zinc-400 underline decoration-zinc-700 underline-offset-4 hover:text-white disabled:opacity-40"
                >
                  Forget cookies
                </button>
              )}
              <span className="text-zinc-500" aria-live="polite">
                {cookieInfo.summary ?? (cookieInfo.error ? '' : 'Export cookies.txt from your browser and paste it here.')}
              </span>
            </div>
            {cookieInfo.error && <p className="mt-1 text-sm text-red-300">{cookieInfo.error}</p>}
            <p className="mt-2 text-xs leading-relaxed text-zinc-500">
              Use only your own account and content you have access to. Cookies stay in this tab's memory,
              are sent only to the extractor for this job, and are deleted right after extraction. Closing
              the tab clears them. Note: some sites flag sessions used from a different IP — a secondary
              account is safer for testing.
            </p>
          </div>
        )}
      </div>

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
            {phase === 'queued' ? 'Queued…' : progress !== null ? `Downloading… ${Math.round(progress)}%` : 'Extracting from the source site…'}
          </p>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-4 border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
          {error}
        </div>
      )}

      {phase === 'done' && files.length > 0 && jobId && (
        <div className="mt-6">
          {files.length > 1 && (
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
                  <p className="text-sm text-zinc-500">
                    {f.kind} · {formatBytes(f.size)}
                  </p>
                </div>
                <a
                  href={jobFileUrl(jobId, f.name)}
                  className="bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200"
                >
                  Download
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-zinc-500">
            Files are kept on the extractor for 30 minutes, then deleted.
          </p>
        </div>
      )}
    </div>
  );
}
