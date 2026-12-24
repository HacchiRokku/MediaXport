# mediaxport

Convert files locally in your browser — no uploads, no accounts.

- **Photos:** JPEG → PNG, PNG → JPEG (quality slider), WebP → PNG, AVIF → PNG, RAW → PNG (embedded JPEG preview extracted; browsers can't decode sensor RAW) (canvas)
- **Video:** GIF → MP4, WebM → MP4 including AV1, MOV → MP4 (FFmpeg WASM, single-thread Project516 core with libdav1d)
- **Audio:** WAV → MP3, AAC → MP3, M4A → MP3 (same FFmpeg WASM core)
- **Office:** DOCX / XLSX / PPTX → PDF (pure-TS `reamkit`, self-hosted substitute fonts)
- **Adobe:** PSD/PSB → PNG/PDF (flattened composite), AI/EPS → PNG/PDF and PS/EPS → PDF (Ghostscript WASM) as separate tools; cards are labelled with the Adobe app each format comes from
- **Social downloads:** YouTube (MP4/MP3), Facebook, Instagram, X/Twitter, Reddit,
  Threads (beta), TikTok, and Pixiv posts — **extension-only**. With the browser
  extension (`extension/`, loaded unpacked or from the stores) extraction +
  downloading happen locally in your browser with your own logged-in sessions —
  no server involved (X also works extension-free via fxtwitter). Without the
  extension, only X/Twitter works; every other tool prompts to install it. The
  `services/extractor/` server lane is no longer wired into the site. Public
  posts usually need no login; private posts need your logged-in browser
  session (the extension uses your browser profile) — see below

Deferred past MVP: PDF → DOCX/XLSX/PPTX (lossy extraction).

## Privacy model (split by feature — read this before marketing copy)

- **Converters:** files never leave the tab. Engines and fonts are self-hosted;
  FFmpeg/Ghostscript download once on first use of those tools.
- **Social downloads:** the extension (in *your* browser) fetches the post and
  downloads the file locally. It sees the URL and your IP; your logged-in
  session cookies stay in your browser profile and are never sent anywhere but
  the source site itself. Nothing is staged on a server. URLs, cookies, and
  file bodies are never logged.

## Develop

```bash
npm install
npm run dev        # copies WASM engines to public/, starts Vite
npm test           # extractor unit tests (needs extractor deps: pip install -r services/extractor/requirements.txt pytest, in a venv)
npm run test:office  # M3 spike: reamkit converts tests/fixtures/*.docx/xlsx/pptx in Node
npm run build      # assets + tsc + vite build → dist/
npm run preview    # preview dist/ (social downloads still call VITE_EXTRACTOR_URL)
```

## Social download extractor (local)

The nine Download tools need the extractor service in `services/extractor/`
(Python FastAPI + yt-dlp + gallery-dl + ffmpeg). It runs on your own machine:

```bash
cd services/extractor
docker compose up --build        # http://localhost:8000
# or without Docker: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
#   .venv/bin/python -m uvicorn app.main:app --port 8000 --no-access-log
#   (native YouTube JS challenges also need Deno or Node on PATH)
```

Point the frontend at it via `.env.local` (local) or Vercel env (production):

```
VITE_EXTRACTOR_URL=http://localhost:8000
```

For a public URL, expose it with a Cloudflare Tunnel
(`cloudflared tunnel --url http://localhost:8000`, after `cloudflared tunnel login`
and creating a tunnel), set `VITE_EXTRACTOR_URL` to that hostname, add your site
domain to the extractor's `ALLOWED_ORIGINS`, and rebuild/redeploy the frontend.
Jobs/files only exist while the machine and tunnel are up. Bump the pinned
yt-dlp/gallery-dl versions in `requirements.txt` monthly or when a site breaks.

Quick-tunnel hostnames change on every restart — prefer a **named tunnel**
(stable hostname). If you do use a quick tunnel, point the site at the new
hostname without rebuilding: open the site once with `?server=https://<new-host>`
(persisted in your browser), or use the server override in the download panel.

**Private posts:** private content is only visible to a logged-in session of an
authorized account — there is no cookie-free way around that. On native (venv)
installs the download tools offer *Log in with browser*: the extractor opens a
real Chrome/Brave window with a temporary profile, you log in yourself, and the
session cookies are held in extractor memory only, deleted when you forget/close
or after 30 minutes. That endpoint is loopback-only (never exposed via tunnel),
and unavailable under Docker (no display) — there, private posts aren't
accessible; public posts still work.

## Deploy (Vercel)

```bash
vercel --prod      # or connect the git repo; build command is `npm run build`
```

- Set `VITE_SOURCE_URL` to the public repo URL so the footer "Source code"
  link works. This is **required**, not cosmetic:
- **AGPL-3.0/GPL:** Ghostscript and the Project516 FFmpeg core ship as WASM in this
  site, and gallery-dl (GPL-2.0) runs in the extractor, so the corresponding source
  must be offered (footer link + this public repo, sufficient build instructions to
  rebuild the artifact). The extractor service is part of the same program.
- Optional kill switch for the extractor: set env `DISABLE_EXTRACTOR=1` (all `/jobs` endpoints return 503).

## How the pieces fit

| Path | What |
|---|---|
| `src/tools.ts` | Tool registry — add a tool by adding an entry |
| `src/lib/images.ts` | Canvas re-encode (no dependencies) |
| `src/lib/media.ts` | FFmpeg singleton (Project516 ST core w/ libdav1d), GIF/WebM/MOV → MP4, WAV/AAC → MP3; odd dimensions auto-evened via scale filter, FFmpeg exit code + log tail surfaced on failure, instance terminated/recreated after a failed exec |
| `src/lib/office.ts` | Reamkit DOCX/XLSX/PPTX → PDF with a **local** font provider (`/fonts/ream/*.ttf`) instead of Ream's jsDelivr auto-download |
| `src/lib/ps.ts` | Separate PS, PSD and AI tools; magic-byte sniff validates the chosen tool, then Ghostscript (`gsConvert`: pdfwrite/pngalpha) or PSD composite/layer-flatten (`ag-psd` + `pdf-lib`) |
| `src/lib/extractor.ts` + `src/components/DownloadPanel.tsx` | Site downloader client: per-site host validation, browser-login sessions (memory-only session IDs), job create/poll/cancel, ZIP for multi-item posts |
| `services/extractor/` | Local FastAPI service: async jobs spawning yt-dlp/gallery-dl (ffmpeg/Deno in Docker), per-site host allowlists, per-job temp dir + ephemeral cookies file (deleted after extraction), 500 MB/1 GB caps, rate limits, 30-min TTL cleanup |
| `scripts/copy-assets.mjs` | Copies FFmpeg core + Ghostscript WASM from `node_modules` to `public/` (gitignored; regenerated on dev/build) |

## Known limits

- Office → PDF is good, not Word-identical (PPTX charts/SmartArt drift most).
  Ream reports fidelity losses; the UI surfaces the count.
- Non-Latin scripts (CJK, Arabic, …) in Office docs render with missing
  glyphs — script fonts are not self-hosted yet.
- INDD → PDF and AI/EPS → SVG aren't offered: INDD is a proprietary layout
  format with no in-browser renderer (export PDF from InDesign; linked images
  aren't embedded), and the bundled Ghostscript WASM build has no SVG device.
- Video conversion caps input at 150 MB; mobile Safari may OOM far earlier
  (desktop recommended). Long 1080p conversions run at ~0.3× realtime in WASM
  (a 2-minute clip takes several minutes — progress is accurate, patience
  required). Animated images flatten to frame 1.
- Social downloaders are best-effort: sites change constantly (Threads has no
  released extractor yet — beta only), YouTube/Meta may bot-check even residential
  IPs, and login sessions used from a different IP can trigger account checkpoints —
  use a secondary account for testing. Public posts on X/Reddit/Pixiv/YouTube
  usually need no login; private posts always need your logged-in browser
  session (the extension runs in your profile).
- Downloads are extension-only: without the extension only X/Twitter works
  (fxtwitter). The `services/extractor/` server in this repo is no longer
  called by the site; it remains as a standalone reference implementation.

## Licenses

This repository's own code (frontend + extractor service) is licensed under the
**GNU AGPL v3** — see [`LICENSE`](LICENSE). That matches the copyleft obligations
of the AGPL components shipped in the built site (their WASM binaries are *not*
committed; `scripts/copy-assets.mjs` copies them from npm at build time, license
texts included). Full citations: [`LICENSES.md`](LICENSES.md) — the site footer
shows only the major licenses and links there.

Third-party components (direct dependencies; full metadata in
`package-lock.json` / `services/extractor/requirements.txt`):

| Component | License |
|---|---|
| This repo (site + extractor code) | AGPL-3.0 (`LICENSE`) |
| `@project516/ffmpeg-wasm-core` 0.19.0 (FFmpeg WASM, full preset incl. libdav1d — the official `@ffmpeg/core` has no AV1 software decoder) | AGPL-3.0-or-later |
| `@wasmedia/wghostscript` (Ghostscript WASM) | AGPL-3.0-or-later |
| `gallery-dl` (extractor runtime) | GPL-2.0-only |
| `yt-dlp` (+ `yt-dlp-ejs` via `[default]`) | Unlicense |
| `fastapi` | MIT |
| `uvicorn`, `websockets` | BSD-3-Clause |
| `curl-cffi` | MIT |
| `@ffmpeg/ffmpeg`, `@ffmpeg/util`, `reamkit`, `ag-psd`, `pdf-lib`, `react`, `react-dom`, `tailwindcss`/`@tailwindcss/vite`, `vite`, `@vitejs/plugin-react`, `oxlint`, `esbuild`, `webextension-polyfill` | MIT |
| `typescript` (dev only) | Apache-2.0 |
| `@types/*` (dev only) | MIT |
| Fonts: OpenMono, Carlito, Caladea, Arimo, Tinos | SIL OFL 1.1 (texts in `public/fonts/` and `public/fonts/ream/`) |
