import { useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { DownloadPanel } from './components/DownloadPanel';
import { ToolPanel } from './components/ToolPanel';
import { tools, type Tool } from './tools';
import { parseExtInfoDetail, probeExtension, type ExtInfo } from './lib/extensionBridge';

function resolveHashId(hash: string): string {
  const id = hash === 'save-link' ? 'yt-mp4' : hash; // old generic-link bookmarks
  return tools.some((t) => t.id === id) ? id : tools[0].id;
}

const GROUP_ORDER: Tool['category'][] = ['Photos', 'Video', 'Audio', 'Office', 'Adobe', 'Download'];

const SOURCE_URL = import.meta.env.VITE_SOURCE_URL as string | undefined;
const YEAR = new Date().getFullYear();

// Major licenses only — full citations live in LICENSES.md (repo root).
const LICENSES: { name: string; license: string; href?: string }[] = [
  { name: 'MediaXport — site, extension and extractor service (this repo)', license: 'AGPL-3.0', href: SOURCE_URL ? `${SOURCE_URL}/blob/master/LICENSE` : undefined },
  { name: 'FFmpeg WASM core (@project516/ffmpeg-wasm-core 0.19.0, incl. FFmpeg, libdav1d, libx264) + NOTICE', license: 'AGPL-3.0-or-later', href: '/ffmpeg/LICENSE' },
  { name: 'Ghostscript WASM (@wasmedia/wghostscript)', license: 'AGPL-3.0-or-later', href: '/gs/LICENSE' },
  { name: 'gallery-dl (extractor service runtime)', license: 'GPL-2.0-only' },
  { name: 'yt-dlp (+ yt-dlp-ejs via [default]) (extractor service)', license: 'Unlicense' },
  { name: 'Fonts: OpenMono, Carlito, Caladea, Arimo, Tinos', license: 'SIL OFL 1.1', href: '/fonts/openmono-OFL.txt' },
];

// MXP watermark in Nothing dot-matrix lettering: a 5-row pixel font drawn
// dot-by-dot (bright white dots, 1-dot strokes, 2-dot letter gaps).
const MX_GLYPHS: Record<string, string[]> = {
  M: ['10001', '11011', '10101', '10001', '10001'],
  X: ['10001', '01010', '00100', '01010', '10001'],
  P: ['11110', '10001', '11110', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '01110'],
  R: ['11110', '10001', '11110', '10100', '10010'],
  T: ['11111', '00100', '00100', '00100', '00100'],
};

export default function App() {
  const [selectedId, setSelectedId] = useState<string>(() =>
    resolveHashId(window.location.hash.replace('#', '')),
  );

  useEffect(() => {
    const onHash = () => {
      const hash = window.location.hash.replace('#', '');
      const id = hash === 'save-link' ? 'yt-mp4' : hash;
      if (tools.some((t) => t.id === id)) setSelectedId(id);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const [extInfo, setExtInfo] = useState<ExtInfo | null | undefined>(undefined);
  const [extPromptDismissed, setExtPromptDismissed] = useState(false);

  useEffect(() => {
    if (extInfo !== null || extPromptDismissed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExtPromptDismissed(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [extInfo, extPromptDismissed]);

  useEffect(() => {
    let cancelled = false;
    void probeExtension().then((info) => {
      if (!cancelled) setExtInfo(info);
    });
    const onReady = (e: Event) => {
      const detail = parseExtInfoDetail((e as CustomEvent).detail);
      if (detail) setExtInfo(detail);
    };
    window.addEventListener('mediaxport:ext-ready', onReady);
    return () => {
      cancelled = true;
      window.removeEventListener('mediaxport:ext-ready', onReady);
    };
  }, []);

  const mxCanvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = mxCanvasRef.current;
    const section = canvas?.parentElement;
    if (!canvas || !section) return;
    const draw = () => {
      const w = section.clientWidth;
      const h = section.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      // Dots sit on the background lattice itself: pitch divides the 14px
      // .dot-grid period, and the word origin snaps to the nearest lattice
      // dot center (page coords 7+14k), so letter dots continue the bg grid.
      const pitch = w >= 640 ? 14 : 7;
      const totalW = 19 * pitch;
      const wordH = 5 * pitch;
      const rect = section.getBoundingClientRect();
      const pageX = rect.left + window.scrollX;
      const pageY = rect.top + window.scrollY;
      const snap = (v: number) => 7 + 14 * Math.ceil((v - 7) / 14);
      const x0 = snap(pageX + w - 16 - totalW) - pageX;
      const h1 = section.querySelector('h1');
      const cy = pageY + (h1 ? h1.offsetTop + h1.clientHeight / 2 : 80);
      const y0 = snap(cy - wordH / 2) - pageY;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      'MXP'.split('').forEach((ch, li) => {
        const glyph = MX_GLYPHS[ch];
        if (!glyph) return;
        glyph.forEach((row, ry) => {
          row.split('').forEach((bit, cx) => {
            if (bit !== '1') return;
            ctx.beginPath();
            ctx.arc(x0 + (li * 7 + cx) * pitch, y0 + ry * pitch, pitch * 0.3, 0, Math.PI * 2);
            ctx.fill();
          });
        });
      });
    };
    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, []);

  const selected = tools.find((t) => t.id === selectedId) ?? tools[0];

  function selectTool(id: string, scroll = false) {
    setSelectedId(id);
    window.history.replaceState(null, '', `#${id}`);
    if (scroll) document.getElementById('convert')?.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <div id="top" className="dot-grid min-h-screen bg-[#0a0a0a] font-mono text-zinc-200 antialiased">
      <Header />

      <main className="mx-auto max-w-6xl px-4">
        <section className="relative overflow-hidden border-b border-zinc-600 py-10 sm:py-14">
          <div className="relative z-0">
            <canvas ref={mxCanvasRef} className="pointer-events-none absolute inset-0" aria-hidden="true" />
            <p className="text-sm text-zinc-300">
              <span className="text-[#06A77D]">$</span> whoami
              <span className="ml-1.5 inline-block h-3.5 w-2 translate-y-0.5 animate-pulse bg-[#06A77D]" aria-hidden="true" />
            </p>
            <h1 className="mt-3 text-4xl font-bold leading-[1.05] tracking-tight text-white sm:text-6xl">
              Convert files.
              <br />
              On your device.
            </h1>
            <p className="mt-5 max-w-2xl text-base leading-relaxed text-zinc-300">
              Photos, video, audio, Office and Adobe files — converted locally in your browser.
              No uploads, no accounts. Social downloads run through the browser extension with
              your own logged-in sessions (see Privacy); local converters never upload.
            </p>
            <p className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-[10px] uppercase tracking-[0.22em] text-zinc-400">
              <span className="flex items-center gap-2"><span className="h-1.5 w-1.5 bg-[#06A77D]" aria-hidden="true" />No uploads</span>
              <span className="flex items-center gap-2"><span className="h-1.5 w-1.5 bg-[#06A77D]" aria-hidden="true" />No accounts</span>
              <span className="flex items-center gap-2"><span className="h-1.5 w-1.5 bg-[#06A77D]" aria-hidden="true" />On-device only</span>
            </p>
            <div className="mt-8 flex flex-wrap gap-3 text-xs font-bold uppercase tracking-[0.18em]">
              <a href="#convert" className="bg-white px-5 py-2.5 text-black hover:bg-zinc-200">
                Start converting ↓
              </a>
              <a href="#tools" className="border border-zinc-700 px-5 py-2.5 text-zinc-200 hover:border-white">
                Browse {tools.length} tools
              </a>
            </div>
          </div>
        </section>

        <section id="tools" className="scroll-mt-20 py-10">
          <h2 className="flex items-center gap-2.5 text-xl font-bold text-white">
            <span className="h-2 w-2 shrink-0 bg-[#06A77D]" aria-hidden="true" />
            ./tools
          </h2>
          {GROUP_ORDER.map((group, gi) => {
            const groupTools = tools.filter((t) => t.category === group);
            if (!groupTools.length) return null;
            return (
              <div key={group} className="mt-8 first:mt-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-bold uppercase tracking-[0.22em] text-zinc-300">
                    <span className="mr-2 text-[#06A77D]">{String(gi + 1).padStart(2, '0')}</span>
                    {group}
                    <span className="ml-3 text-[10px] font-normal text-zinc-500">{String(groupTools.length).padStart(2, '0')} tools</span>
                  </h3>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {groupTools.map((tool) => {
                    const active = tool.id === selected.id;
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        onClick={() => selectTool(tool.id, true)}
                        aria-pressed={active}
                        className={`tech-corners border p-4 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#06A77D] ${
                          active
                            ? 'border-white border-l-4 border-l-[#06A77D] bg-zinc-900'
                            : 'border-zinc-800 bg-zinc-950 hover:border-zinc-500'
                        }`}
                      >
                        {tool.app && (
                          <span className="block text-xs font-bold uppercase tracking-[0.18em] text-zinc-200">{tool.app}</span>
                        )}
                        <span className={`block font-bold text-white ${tool.app ? 'mt-2' : ''}`}>{tool.label}</span>
                        <span className="mt-1 block text-sm leading-relaxed text-zinc-300">{tool.note}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>

        <section id="convert" className="scroll-mt-20 border-t border-zinc-600 py-10">
          <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xl font-bold text-white">
            <span className="h-2 w-2 shrink-0 bg-[#06A77D]" aria-hidden="true" />
            <span>./{selected.id}</span> <span className="font-normal text-zinc-300">— {selected.label}</span>
          </h2>
          <div className="mt-4">
            {selected.download ? (
              <DownloadPanel key={selected.id} config={selected.download} extInfo={extInfo} />
            ) : (
              <ToolPanel key={selected.id} tool={selected} />
            )}
          </div>
        </section>

        <section id="privacy" className="scroll-mt-20 border-t border-zinc-600 py-10">
          <h2 className="flex items-center gap-2.5 text-xl font-bold text-white">
            <span className="h-2 w-2 shrink-0 bg-[#06A77D]" aria-hidden="true" />
            ./privacy
          </h2>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="border border-zinc-800 bg-zinc-950 p-4">
              <h3 className="font-bold text-white">Converters</h3>
              <p className="mt-2 text-justify text-sm leading-relaxed text-zinc-300">
                Converted on your device. Files are never uploaded — open DevTools → Network while
                converting and you will see no requests carrying your file. Engines (FFmpeg,
                Ghostscript, fonts) are self-hosted and download once, only when a tool needs them.
              </p>
            </div>
            <div className="border border-zinc-800 bg-zinc-950 p-4">
              <h3 className="font-bold text-white">Social downloads</h3>
              <p className="mt-2 text-justify text-sm leading-relaxed text-zinc-300">
                With the browser extension, extraction and downloading happen in your browser using
                your own logged-in sessions — cookies never leave this device and nothing passes
                through a MediaXport server. Downloads are extension-only: without the extension,
                only X/Twitter still works (via fxtwitter, below) and every other tool prompts you
                to install it. The extension sees the post URL and your IP, the same as opening
                the post yourself.
              </p>
              <p className="mt-3 text-sm font-bold text-zinc-200">Who else sees network traffic</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed text-zinc-300">
                <li>The site host — ordinary web logs (IP, user-agent) for page/asset loads. No analytics or tracking code runs on this site.</li>
                <li>Source-site CDNs (Meta, X, TikTok, Pixiv…) — the media fetches themselves, like any download.</li>
                <li>api.fxtwitter.com — only for X lookups that can't be read from your logged-in browser tab; it sees the tweet ID and your IP.</li>
                <li>GitHub — only if you download the extension build from Releases.</li>
              </ul>
            </div>
          </div>
        </section>

      </main>

      <footer className="border-t border-zinc-600 bg-black">
        <div id="source" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-6 text-sm text-zinc-300">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>© {YEAR} MediaXport · AGPL-3.0</p>
            <span className="flex items-center gap-5">
              <a
                href={SOURCE_URL ? `${SOURCE_URL}/blob/master/LICENSES.md` : '#licenses'}
                className="text-zinc-300 underline decoration-zinc-700 underline-offset-4 hover:text-white"
              >
                Licenses
              </a>
              <a
                href={SOURCE_URL ?? '#source'}
                title="Site source code (AGPL-3.0)"
                className="text-zinc-300 underline decoration-zinc-700 underline-offset-4 hover:text-white"
              >
                Source code (AGPL-3.0) ↗
              </a>
            </span>
          </div>
          <div id="licenses" className="scroll-mt-24">
            <p className="mt-6 text-xs uppercase tracking-[0.18em] text-zinc-300">
              Major licenses — full citations in Github
            </p>
            <ul className="mt-3 divide-y divide-zinc-800 border border-zinc-800 bg-zinc-950">
              {LICENSES.map((row) => (
                <li key={row.name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
                  <span className="text-sm text-zinc-300">{row.name}</span>
                  {row.href ? (
                    <a
                      href={row.href}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-bold uppercase tracking-[0.14em] text-[#06A77D] underline decoration-zinc-700 underline-offset-4 hover:text-white"
                    >
                      {row.license}
                    </a>
                  ) : (
                    <span className="text-xs font-bold uppercase tracking-[0.14em] text-zinc-300">{row.license}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </footer>

      {extInfo === null && !extPromptDismissed && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setExtPromptDismissed(true)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ext-prompt-title"
            className="tech-corners relative w-full max-w-md border border-zinc-600 bg-black p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setExtPromptDismissed(true)}
              className="absolute right-3 top-3 px-1 text-lg leading-none text-zinc-400 hover:text-white"
            >
              ×
            </button>
            <h2 id="ext-prompt-title" className="flex items-center gap-2.5 text-lg font-bold text-white">
              <span className="h-2 w-2 shrink-0 bg-[#06A77D]" aria-hidden="true" />
              Extension required
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-zinc-300">
              The download tools run entirely in your browser through the MediaXport extension —
              extraction uses your own logged-in sessions and nothing passes through a server.
              Install the extension to use YouTube, Reddit, Facebook, Instagram, Threads, TikTok
              and Pixiv downloads. Converter tools work without it, and X/Twitter works
              extension-free.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a
                href="https://github.com/HacchiRokku/MediaXport/releases"
                target="_blank"
                rel="noreferrer"
                className="bg-white px-4 py-2.5 text-xs font-bold uppercase tracking-[0.18em] text-black hover:bg-zinc-200"
              >
                Get the extension ↗
              </a>
              <button
                type="button"
                onClick={() => setExtPromptDismissed(true)}
                className="border border-zinc-700 px-4 py-2.5 text-xs font-bold uppercase tracking-[0.18em] text-zinc-300 hover:border-white hover:text-white"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="h-8" aria-hidden="true" />
      <div className="fixed inset-x-0 bottom-0 z-20 grid h-8 grid-cols-[1fr_auto_1fr] items-center border-t border-zinc-600 bg-black px-4 text-[10px] uppercase tracking-[0.18em] text-zinc-400">
        <span className="justify-self-start text-zinc-300">MediaXport</span>
        <span className="hidden justify-self-center text-zinc-300 sm:inline">{selected.id}</span>
        <span
          role="status"
          aria-live="polite"
          className="inline-flex items-center gap-2 justify-self-end border border-zinc-700 px-2 py-0.5"
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 ${
              extInfo ? 'bg-[#06A77D]' : extInfo === null ? 'bg-red-500' : 'animate-pulse bg-zinc-500'
            }`}
          />
          <span className={extInfo ? 'text-zinc-200' : extInfo === null ? 'text-red-300' : 'text-zinc-300'}>
            <span className="hidden sm:inline">
              {extInfo
                ? `Extension detected · ${extInfo.build} build`
                : extInfo === null
                  ? 'Extension not installed'
                  : 'Checking for extension…'}
            </span>
            <span className="sm:hidden">
              {extInfo ? `Connected · ${extInfo.build}` : extInfo === null ? 'Not installed' : 'Checking…'}
            </span>
          </span>
        </span>
      </div>
    </div>
  );
}
