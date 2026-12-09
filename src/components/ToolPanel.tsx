import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tool } from '../tools';
import { formatBytes, saveBlob } from '../lib/download';
import type { ConvertResult } from '../lib/types';
import { DropZone } from './DropZone';

interface Queued {
  id: number;
  file: File;
}

interface Done extends ConvertResult {
  id: number;
  sourceName: string;
}

export interface SeedFile {
  file: File;
  nonce: number;
}

interface Props {
  tool: Tool;
  seed?: SeedFile | null;
}

function acceptedBy(tool: Tool, file: File) {
  const tokens = tool.accept.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length) return true;
  const name = file.name.toLowerCase();
  return tokens.some((t) =>
    t.startsWith('.') ? name.endsWith(t) : file.type.toLowerCase().startsWith(t.replace('*', '')),
  );
}

export function ToolPanel({ tool, seed }: Props) {
  const [queue, setQueue] = useState<Queued[]>([]);
  const [results, setResults] = useState<Done[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ pct: number | null; label?: string } | null>(null);
  const [current, setCurrent] = useState(0);
  const [quality, setQuality] = useState(0.92);
  const nextId = useRef(1);
  const seenSeed = useRef<number | undefined>(undefined);

  const addFiles = useCallback(
    (incoming: File[]) => {
      const ok: Queued[] = [];
      const skipped: string[] = [];
      for (const file of incoming) {
        if (acceptedBy(tool, file)) ok.push({ id: nextId.current++, file });
        else skipped.push(file.name);
      }
      if (ok.length) setQueue((q) => [...q, ...ok]);
      if (skipped.length) {
        setErrors((e) => [...e, `Skipped (wrong format for ${tool.from}): ${skipped.join(', ')}`]);
      }
    },
    [tool],
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) addFiles(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFiles]);

  useEffect(() => {
    if (seed && seed.nonce !== seenSeed.current) {
      seenSeed.current = seed.nonce;
      addFiles([seed.file]);
    }
  }, [seed, addFiles]);

  async function convertAll() {
    setRunning(true);
    setErrors([]);
    const snapshot = queue;
    for (let i = 0; i < snapshot.length; i++) {
      const { file } = snapshot[i];
      setCurrent(i + 1);
      setProgress({ pct: null, label: `Converting ${file.name}…` });
      try {
        const result = await tool.run(file, (pct, label) => setProgress({ pct, label }), { quality });
        setResults((r) => [...r, { ...result, id: nextId.current++, sourceName: file.name }]);
      } catch (e) {
        setErrors((errs) => [...errs, `${file.name}: ${e instanceof Error ? e.message : 'Conversion failed'}`]);
      }
    }
    setProgress(null);
    setRunning(false);
    setQueue([]);
  }

  return (
    <div>
      <DropZone
        accept={tool.accept}
        label={`Drop ${tool.from} files here`}
        onFiles={addFiles}
      />

      {tool.id === 'png-to-jpeg' && (
        <label className="mt-4 flex items-center gap-3 text-sm text-zinc-400">
          <span>JPEG quality</span>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.01}
            value={quality}
            disabled={running}
            onChange={(e) => setQuality(Number(e.target.value))}
            className="w-48 accent-white"
            aria-label="JPEG quality"
          />
          <span className="text-white">{Math.round(quality * 100)}%</span>
        </label>
      )}

      {queue.length > 0 && (
        <ul className="mt-4 divide-y divide-zinc-800 border border-zinc-800">
          {queue.map((q) => (
            <li key={q.id} className="flex items-center justify-between px-3 py-2 text-sm">
              <span className="truncate text-zinc-200">
                {q.file.name} <span className="text-zinc-500">({formatBytes(q.file.size)})</span>
              </span>
              <button
                type="button"
                disabled={running}
                aria-label={`Remove ${q.file.name}`}
                onClick={() => setQueue((prev) => prev.filter((x) => x.id !== q.id))}
                className="px-2 text-zinc-500 hover:text-white disabled:opacity-40"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {running && progress && (
        <div className="mt-4">
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.pct ?? undefined}
            aria-label="Conversion progress"
            className="h-1.5 w-full overflow-hidden bg-zinc-800"
          >
            <div
              className={`h-full bg-white transition-all ${progress.pct === null ? 'w-1/3 animate-pulse' : ''}`}
              style={progress.pct === null ? undefined : { width: `${progress.pct}%` }}
            />
          </div>
          <p className="mt-2 text-sm text-zinc-400">
            {progress.label ?? `Converting file ${current}…`}
          </p>
        </div>
      )}

      {errors.length > 0 && (
        <div role="alert" className="mt-4 border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
          {errors.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={running || queue.length === 0}
          onClick={convertAll}
          className="bg-white px-5 py-2.5 font-bold text-black hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {running ? 'Converting…' : `Convert to ${tool.to}`}
        </button>
        {(results.length > 0 || queue.length > 0) && !running && (
          <button
            type="button"
            onClick={() => {
              setResults([]);
              setQueue([]);
              setErrors([]);
            }}
            className="border border-zinc-700 px-4 py-2.5 text-zinc-300 hover:border-zinc-500 hover:text-white"
          >
            Clear
          </button>
        )}
        <span className="text-sm text-zinc-500">No uploads — conversion happens in this tab.</span>
      </div>

      {results.length > 0 && (
        <ul className="mt-6 space-y-3">
          {results.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-3 border border-zinc-800 bg-zinc-950 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="truncate font-bold text-white">{r.filename}</p>
                <p className="text-sm text-zinc-500">
                  from {r.sourceName} · {formatBytes(r.blob.size)}
                  {r.note ? ` · ${r.note}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => saveBlob(r.blob, r.filename)}
                className="bg-white px-4 py-2 font-bold text-black hover:bg-zinc-200"
              >
                Download
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
