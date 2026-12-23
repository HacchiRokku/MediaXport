# Licenses

This file is the canonical record of the licenses covering everything
MediaXport ships or bundles — the site, the browser extension, and the
extractor service in this repository — including third-party components.

**How to use it:** the site footer shows only the major licenses
(copyleft, Unlicense and fonts). This file lists *all* of them, grouped
by license, with the version where pinned and where the full license
text lives. Full dependency metadata is in `package-lock.json` (npm)
and `services/extractor/requirements.txt` (Python).

License texts that ship with the built site:

- AGPL texts for the WASM engines: `/ffmpeg/LICENSE` + `/ffmpeg/NOTICE`,
  `/gs/LICENSE` (copied from npm by `scripts/copy-assets.mjs`)
- Font texts: `/fonts/openmono-OFL.txt`, `/fonts/ream/OFL.txt`
- This repository's license: [`LICENSE`](LICENSE)

## Copyleft licenses

Source must be offered to users of these components. For the AGPL
components shipped in the built site, the corresponding source of this
repository is offered from the footer's "Source code (AGPL-3.0)" link.

| Component | Version | License | Full text |
|---|---|---|---|
| MediaXport (this repo: site, extension, extractor service) | — | AGPL-3.0 | [`LICENSE`](LICENSE) |
| `@project516/ffmpeg-wasm-core` (FFmpeg WASM, full preset incl. libdav1d, libx264) | 0.19.0 | AGPL-3.0-or-later | `/ffmpeg/LICENSE`, `/ffmpeg/NOTICE` |
| `@wasmedia/wghostscript` (Ghostscript WASM) | — | AGPL-3.0-or-later | `/gs/LICENSE` |
| `gallery-dl` (extractor service runtime) | 1.32.22 | GPL-2.0-only | upstream project |

The FFmpeg core is the Project516 single-thread build (full preset);
the official `@ffmpeg/core` has no AV1 software decoder.

## Permissive licenses

MIT, BSD and Apache-2.0 components. Versions follow `package-lock.json`
(npm) and `services/extractor/requirements.txt` (Python).

| Component | License |
|---|---|
| `@ffmpeg/ffmpeg`, `@ffmpeg/util` (FFmpeg WASM loader) | MIT |
| `reamkit`, `ag-psd`, `pdf-lib` (document/media engines) | MIT |
| `react`, `react-dom` | MIT |
| `tailwindcss`, `@tailwindcss/vite`, `vite`, `@vitejs/plugin-react` | MIT |
| `webextension-polyfill` (extension) | MIT |
| `fastapi`, `curl-cffi` (extractor service) | MIT |
| `uvicorn`, `websockets` (extractor service) | BSD-3-Clause |
| `typescript` (dev only) | Apache-2.0 |
| `esbuild`, `oxlint` (build tooling, dev only) | MIT |
| `@types/*` (dev only, type definitions) | MIT |

## Public domain

| Component | Version | License |
|---|---|---|
| `yt-dlp` (+ `yt-dlp-ejs` via `[default]`, extractor service) | 2026.12.6 | Unlicense |

## Fonts

SIL Open Font License 1.1 (OFL). License texts ship with the fonts.

| Font | License | Text |
|---|---|---|
| OpenMono | SIL OFL 1.1 | `/fonts/openmono-OFL.txt` |
| Carlito, Caladea, Arimo, Tinos (substitute fonts) | SIL OFL 1.1 | `/fonts/ream/OFL.txt` |

## Notes

- The footer shows the copyleft, Unlicense and font licenses above
  (the "major licenses"); everything else is cited here only.
- `yt-dlp` and `gallery-dl` versions are pinned in
  `services/extractor/requirements.txt`. The extractor service is no
  longer called by the site (downloads are extension-only) but remains
  in this repository under AGPL-3.0, so its dependencies are cited here
  for completeness.
