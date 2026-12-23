import { useEffect, useState } from 'react';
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

  const selected = tools.find((t) => t.id === selectedId) ?? tools[0];

  function selectTool(id: string, scroll = false) {
    setSelectedId(id);
    window.history.replaceState(null, '', `#${id}`);
    if (scroll) document.getElementById('convert')?.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <div id="top" className="min-h-screen bg-[#0a0a0a] font-mono text-zinc-200 antialiased">
      <Header />

      <main className="mx-auto max-w-6xl px-4">
        <section className="border-b border-zinc-800 py-14 sm:py-20">
          <p className="text-sm text-zinc-400">$ whoami</p>
          <h1 className="mt-3 text-4xl font-bold leading-[1.05] tracking-tight text-white sm:text-6xl">
            Convert files.
            <br />
            On your device.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-zinc-400">
            Photos, video, audio, Office and Adobe files — converted locally in your browser.
            No uploads, no accounts. Social downloads run through the browser extension with
            your own logged-in sessions (see Privacy); local converters never upload.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 text-sm">
            <a href="#convert" className="bg-white px-5 py-2.5 font-bold text-black hover:bg-zinc-200">
              Start converting ↓
            </a>
            <a href="#tools" className="border border-zinc-700 px-5 py-2.5 text-zinc-200 hover:border-white">
              Browse {tools.length} tools
            </a>
          </div>
        </section>

        <section id="tools" className="scroll-mt-20 py-10">
          <h2 className="text-xl font-bold text-white">./tools</h2>
          {GROUP_ORDER.map((group) => {
            const groupTools = tools.filter((t) => t.category === group);
            if (!groupTools.length) return null;
            return (
              <div key={group} className="mt-8 first:mt-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-bold uppercase tracking-wide text-zinc-400">{group}</h3>
                  {group === 'Download' && (
                    <span
                      role="status"
                      aria-live="polite"
                      className="inline-flex items-center gap-2 border border-zinc-800 bg-zinc-950 px-3 py-1 text-xs"
                    >
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 ${
                          extInfo
                            ? 'bg-white'
                            : extInfo === null
                              ? 'bg-red-500'
                              : 'animate-pulse bg-zinc-500'
                        }`}
                      />
                      <span className={extInfo ? 'text-zinc-200' : extInfo === null ? 'text-red-300' : 'text-zinc-400'}>
                        {extInfo
                          ? `Extension detected · ${extInfo.build} build`
                          : extInfo === null
                            ? 'Extension not installed'
                            : 'Checking for extension…'}
                      </span>
                    </span>
                  )}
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
                        className={`border p-4 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                          active
                            ? 'border-white bg-zinc-900'
                            : 'border-zinc-800 bg-zinc-950 hover:border-zinc-500'
                        }`}
                      >
                        <span className="flex items-center justify-between text-xs text-zinc-400">
                          <span>{tool.app ?? ''}</span>
                          <span>
                            {tool.from} → {tool.to}
                          </span>
                        </span>
                        <span className="mt-2 block font-bold text-white">{tool.label}</span>
                        <span className="mt-1 block text-sm leading-relaxed text-zinc-400">{tool.note}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>

        <section id="convert" className="scroll-mt-20 border-t border-zinc-800 py-10">
          <h2 className="text-xl font-bold text-white">
            ./{selected.id} <span className="font-normal text-zinc-400">— {selected.label}</span>
          </h2>
          <div className="mt-4">
            {selected.download ? (
              <DownloadPanel key={selected.id} config={selected.download} extInfo={extInfo} />
            ) : (
              <ToolPanel key={selected.id} tool={selected} />
            )}
          </div>
        </section>

        <section id="privacy" className="scroll-mt-20 border-t border-zinc-800 py-10">
          <h2 className="text-xl font-bold text-white">./privacy</h2>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="border border-zinc-800 bg-zinc-950 p-4">
              <h3 className="font-bold text-white">Converters</h3>
              <p className="mt-2 text-justify text-sm leading-relaxed text-zinc-400">
                Converted on your device. Files are never uploaded — open DevTools → Network while
                converting and you will see no requests carrying your file. Engines (FFmpeg,
                Ghostscript, fonts) are self-hosted and download once, only when a tool needs them.
              </p>
            </div>
            <div className="border border-zinc-800 bg-zinc-950 p-4">
              <h3 className="font-bold text-white">Social downloads</h3>
              <p className="mt-2 text-justify text-sm leading-relaxed text-zinc-400">
                With the browser extension, extraction and downloading happen in your browser using
                your own logged-in sessions — cookies never leave this device and nothing passes
                through a mediaxport server. Downloads are extension-only: without the extension,
                only X/Twitter still works (via fxtwitter, below) and every other tool prompts you
                to install it. The extension sees the post URL and your IP, the same as opening
                the post yourself.
              </p>
              <p className="mt-3 text-sm font-bold text-zinc-200">Who else sees network traffic</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed text-zinc-400">
                <li>The site host — ordinary web logs (IP, user-agent) for page/asset loads. No analytics or tracking code runs on this site.</li>
                <li>Source-site CDNs (Meta, X, TikTok, Pixiv…) — the media fetches themselves, like any download.</li>
                <li>api.fxtwitter.com — only for X lookups that can't be read from your logged-in browser tab; it sees the tweet ID and your IP.</li>
                <li>GitHub — only if you download the extension build from Releases.</li>
              </ul>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-800">
        <div
          id="source"
          className="mx-auto flex max-w-6xl scroll-mt-24 flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm text-zinc-400"
        >
          <p>
            © {YEAR} mediaxport · OpenMono/substitute fonts (OFL) · FFmpeg core + Ghostscript (AGPL)
          </p>
          <a
            href={SOURCE_URL ?? '#source'}
            title="Site source code (AGPL-3.0)"
            className="text-zinc-300 underline decoration-zinc-700 underline-offset-4 hover:text-white"
          >
            Source code (AGPL-3.0) ↗
          </a>
        </div>
      </footer>
    </div>
  );
}
