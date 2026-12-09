import { useState } from 'react';
import { saveBlob, formatBytes } from '../lib/download';
import { fetchViaProxy, type FetchedLink } from '../lib/link';

interface Props {
  onConvertFile: (file: File, toolId: string) => void;
}

const HANDOFF: Record<string, { toolId: string; label: string }> = {
  'image/png': { toolId: 'png-to-jpeg', label: 'Convert PNG → JPEG' },
  'image/jpeg': { toolId: 'jpeg-to-png', label: 'Convert JPEG → PNG' },
  'image/webp': { toolId: 'webp-to-png', label: 'Convert WebP → PNG' },
  'image/gif': { toolId: 'gif-to-mp4', label: 'Convert GIF → MP4 (on-device)' },
  'video/webm': { toolId: 'webm-to-mp4', label: 'Convert WebM → MP4 (on-device)' },
  'application/zip': { toolId: 'docx-to-pdf', label: 'Convert Office → PDF (on-device)' },
};

export function LinkPanel({ onConvertFile }: Props) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FetchedLink | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const target = url.trim();
    if (!target) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await fetchViaProxy(target));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setBusy(false);
    }
  }

  const handoff = result ? HANDOFF[result.mime] : undefined;

  return (
    <div>
      <p className="mb-4 border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-400">
        Your browser asks <span className="text-zinc-100">our proxy server</span> to fetch this URL and
        stream it back. The site hosting the file and our proxy both see the request (IP, URL, time) —
        the file is never stored. If a site blocks direct fetching, try downloading it in a new tab and
        dropping the file into a converter above. Social-media sites are not supported in this version.
      </p>

      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row">
        <label htmlFor="link-url" className="sr-only">File URL</label>
        <input
          id="link-url"
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/file.pdf"
          className="min-w-0 flex-1 border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-white placeholder:text-zinc-600 focus:border-white focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy}
          className="bg-white px-5 py-2.5 font-bold text-black hover:bg-zinc-200 disabled:opacity-40"
        >
          {busy ? 'Fetching…' : 'Fetch file'}
        </button>
      </form>

      {error && (
        <div role="alert" className="mt-4 border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
          {error}
        </div>
      )}

      {busy && result === null && (
        <p className="mt-4 text-sm text-zinc-400">Downloading through the proxy…</p>
      )}

      {result && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border border-zinc-800 bg-zinc-950 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-bold text-white">{result.filename}</p>
            <p className="text-sm text-zinc-500">
              {result.kind} · {formatBytes(result.blob.size)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {handoff && (
              <button
                type="button"
                onClick={() =>
                  onConvertFile(
                    new File([result.blob], result.filename, { type: result.mime }),
                    handoff.toolId,
                  )
                }
                className="border border-zinc-600 px-4 py-2 font-bold text-white hover:border-white"
              >
                {handoff.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => saveBlob(result.blob, result.filename)}
              className="bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200"
            >
              Download
            </button>
          </div>
        </div>
      )}

      {result?.mime === 'application/pdf' && (
        <p className="mt-3 text-sm text-zinc-500">
          PDF → Office conversion is planned after the MVP; the file above is ready to download.
        </p>
      )}
    </div>
  );
}
