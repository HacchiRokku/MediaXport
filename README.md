# mediaxport

Convert files locally in your browser — no uploads, no accounts.

- **Media:** JPEG → PNG, PNG → JPEG (quality slider), WebP → PNG (canvas);
  GIF → MP4, WebM → MP4 including AV1 (FFmpeg WASM, single-thread Project516 core with libdav1d)
- **Office:** DOCX / XLSX / PPTX → PDF (pure-TS `reamkit`, self-hosted substitute fonts)
- **Adobe:** PS/EPS → PDF (Ghostscript WASM) and PSD → PDF (flattened composite) as separate tools
- **Link downloads:** fetch a direct file URL through a small SSRF-safe proxy on Vercel
  (`api/fetch.js`), then optionally hand the file to a converter — still on-device

Deferred past MVP: PDF → DOCX/XLSX/PPTX (lossy extraction), and social-media
extractors (separate long-running service; ToS/legal risk — see Privacy below).

## Privacy model (split by feature — read this before marketing copy)

- **Converters:** files never leave the tab. Engines and fonts are self-hosted;
  FFmpeg/Ghostscript download once on first use of those tools.
- **Link downloads:** our proxy fetches the URL server-side and streams it back.
  The origin site and the proxy see the request (IP, URL, time). Files are never
  stored and bodies are never logged.

## Develop

```bash
npm install
npm run dev        # copies WASM engines to public/, starts Vite (proxy mounted locally)
npm test           # SSRF guard unit tests (node --test)
npm run test:office  # M3 spike: reamkit converts tests/fixtures/*.docx/xlsx/pptx in Node
npm run build      # assets + tsc + vite build → dist/
npm run preview    # preview dist/ (note: /api/fetch is NOT available in preview)
```

## Deploy (Vercel)

```bash
vercel --prod      # or connect the git repo; build command is `npm run build`
```

- Set `VITE_SOURCE_URL` to the public repo URL so the footer "Source code"
  link works. This is **required**, not cosmetic:
- **AGPL-3.0:** Ghostscript and the Project516 FFmpeg core ship as WASM in this
  site, so the corresponding source of the deployed site must be offered (footer
  link + this public repo, sufficient build instructions to rebuild the artifact).
  The proxy code in `api/` is part of the same deployed program.
- Optional kill switch for the proxy: set env `DISABLE_FETCH_PROXY=1`.

## How the pieces fit

| Path | What |
|---|---|
| `src/tools.ts` | Tool registry — add a tool by adding an entry |
| `src/lib/images.ts` | Canvas re-encode (no dependencies) |
| `src/lib/media.ts` | FFmpeg singleton (Project516 ST core w/ libdav1d), GIF/WebM → MP4; odd dimensions auto-evened via scale filter, FFmpeg exit code + log tail surfaced on failure, instance terminated/recreated after a failed exec |
| `src/lib/office.ts` | Reamkit DOCX/XLSX/PPTX → PDF with a **local** font provider (`/fonts/ream/*.ttf`) instead of Ream's jsDelivr auto-download |
| `src/lib/ps.ts` | Separate PS and PSD tools; magic-byte sniff validates the chosen tool, then Ghostscript (`psToPdf`) or PSD composite/layer-flatten (`ag-psd` + `pdf-lib`) |
| `src/lib/link.ts` | Calls the proxy, sniffs type from magic bytes, hands off to converters |
| `api/fetch.js` | Vercel Function: POST `{url}` → streamed file. SSRF guards in `api/_lib/guards.js` (scheme/port allowlist, DNS + private/metadata IP rejection, re-validated per redirect), per-IP rate limit in `api/_lib/ratelimit.js`, 100 MB / 15 s caps, stream-never-store |
| `scripts/copy-assets.mjs` | Copies FFmpeg core + Ghostscript WASM from `node_modules` to `public/` (gitignored; regenerated on dev/build) |

## Known limits

- Office → PDF is good, not Word-identical (PPTX charts/SmartArt drift most).
  Ream reports fidelity losses; the UI surfaces the count.
- Non-Latin scripts (CJK, Arabic, …) in Office docs render with missing
  glyphs — script fonts are not self-hosted yet.
- Video conversion caps input at 150 MB; mobile Safari may OOM far earlier
  (desktop recommended). Long 1080p conversions run at ~0.3× realtime in WASM
  (a 2-minute clip takes several minutes — progress is accurate, patience
  required). Animated images flatten to frame 1.
- The proxy validates resolved IPs, then `fetch` re-resolves (small
  DNS-rebinding residual — documented in `api/_lib/guards.js`).
- Rate limiting is per-serverless-instance memory; use a shared store if abused.

## Licenses

OpenMono (SIL OFL 1.1, self-host subset — see `public/fonts/`), FFmpeg via
`@project516/ffmpeg-wasm-core` (AGPL-3.0-or-later, full preset incl. libdav1d —
the official `@ffmpeg/core` has no AV1 software decoder),
Ghostscript/`@wasmedia/wghostscript` (AGPL-3.0 — site source offered above),
Ream (`reamkit`, MIT), `ag-psd` + `pdf-lib` (MIT), substitute fonts Carlito/Caladea/Arimo/Tinos
(SIL OFL, via `@expo-google-fonts` packages).
