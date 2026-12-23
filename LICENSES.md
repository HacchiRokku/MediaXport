# Licenses

MediaXport — the site, browser extension and extractor service in this
repository — is licensed under the **GNU AGPL v3**; see [`LICENSE`](LICENSE).

The site is deployed publicly with AGPL-licensed WASM components, so the
corresponding source of this repository is offered from the footer's
"Source code (AGPL-3.0)" link. The AGPL license texts also ship alongside
the binaries they cover (`/ffmpeg/LICENSE`, `/ffmpeg/NOTICE`,
`/gs/LICENSE`, copied from npm by `scripts/copy-assets.mjs`), and font
license texts ship in `public/fonts/` (OpenMono) and `public/fonts/ream/`
(substitute fonts).

## Major licenses

Shown in the site footer:

| Component | License |
|---|---|
| MediaXport (this repo) | AGPL-3.0 |
| `@project516/ffmpeg-wasm-core` 0.19.0 (FFmpeg WASM, full preset incl. libdav1d, libx264) | AGPL-3.0-or-later |
| `@wasmedia/wghostscript` (Ghostscript WASM) | AGPL-3.0-or-later |
| `gallery-dl` 1.32.22 (extractor service runtime) | GPL-2.0-only |
| `yt-dlp` 2026.12.6 (+ `yt-dlp-ejs` via `[default]`, extractor service) | Unlicense |
| Fonts: OpenMono, Carlito, Caladea, Arimo, Tinos | SIL OFL 1.1 |

## All third-party components

Direct dependencies (full metadata in `package-lock.json` /
`services/extractor/requirements.txt`):

| Component | License |
|---|---|
| MediaXport (this repo: site, extension, extractor service) | AGPL-3.0 |
| `@project516/ffmpeg-wasm-core` 0.19.0 (FFmpeg WASM core) | AGPL-3.0-or-later |
| `@wasmedia/wghostscript` (Ghostscript WASM) | AGPL-3.0-or-later |
| `gallery-dl` (extractor runtime) | GPL-2.0-only |
| `yt-dlp` (+ `yt-dlp-ejs` via `[default]`) | Unlicense |
| `fastapi` | MIT |
| `uvicorn`, `websockets` | BSD-3-Clause |
| `curl-cffi` | MIT |
| `@ffmpeg/ffmpeg`, `@ffmpeg/util` | MIT |
| `reamkit`, `ag-psd`, `pdf-lib` | MIT |
| `react`, `react-dom` | MIT |
| `tailwindcss`, `@tailwindcss/vite`, `vite`, `@vitejs/plugin-react`, `oxlint`, `esbuild` (build tooling) | MIT |
| `webextension-polyfill` (extension) | MIT |
| `typescript` (dev only) | Apache-2.0 |
| `@types/*` (dev only) | MIT |
| Fonts: OpenMono, Carlito, Caladea, Arimo, Tinos | SIL OFL 1.1 |

## Notes

- The FFmpeg core is the Project516 single-thread build (full preset);
  the official `@ffmpeg/core` has no AV1 software decoder. Its `NOTICE`
  file ships at `/ffmpeg/NOTICE`.
- `yt-dlp` and `gallery-dl` versions are pinned in
  `services/extractor/requirements.txt`. The extractor service is no
  longer called by the site (downloads are extension-only) but remains
  in this repository under AGPL-3.0.
- Font license texts: `/fonts/openmono-OFL.txt` and
  `/fonts/ream/OFL.txt` ship with the fonts.
