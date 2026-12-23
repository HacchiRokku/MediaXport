import { replaceExt } from './download';
import type { ConvertResult, ProgressFn } from './types';

// PS/EPS and AI (PostScript- or PDF-based) -> PDF/PNG via Ghostscript WASM
// (self-hosted under /gs/, ~17 MB, lazy-loaded); PSD/PSB -> PNG/PDF via the
// flattened composite (ag-psd -> canvas -> pdf-lib). Magic bytes
// (%!PS = PostScript, %PDF = PDF-based AI, 8BPS = Photoshop incl. PSB)
// validate that the dropped file matches the chosen tool.
const DOS_EPS_MAGIC = [0xc5, 0xd0, 0xd3, 0xc6];

function sniff(bytes: Uint8Array): 'ps' | 'psd' {
  // DOS/Windows binary EPS starts with a 30-byte header before the %!PS section.
  if (DOS_EPS_MAGIC.every((b, i) => bytes[i] === b)) return 'ps';
  const head = new TextDecoder().decode(bytes.slice(0, 4));
  if (head === '8BPS') return 'psd';
  // Tolerate a BOM / leading whitespace before %!PS (Ghostscript accepts both).
  // Modern .ai files are PDF-based (%PDF header) and take the same path.
  const text = new TextDecoder().decode(bytes.slice(0, 64)).replace(/^\uFEFF\s*/, '');
  if (text.startsWith('%!') || text.startsWith('%PDF')) return 'ps';
  throw new Error('Unrecognised file — expected PostScript (.ps/.eps), Illustrator (.ai), or Photoshop (.psd/.psb)');
}

// Document %%BoundingBox size from the header, if present. Some producers
// (Adobe InDesign/AGM) never call setpagesize and rely on this comment, so
// pdfwrite's default Letter page clips their content (e.g. landscape spreads).
function boundingBoxSize(bytes: Uint8Array): { w: number; h: number } | null {
  const head = new TextDecoder().decode(bytes.slice(0, 8192));
  const m = head.match(/%%BoundingBox:\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const w = Math.round(Number(m[3]) - Number(m[1]));
  const h = Math.round(Number(m[4]) - Number(m[2]));
  return w > 0 && h > 0 ? { w, h } : null;
}

// EPSF in the header line marks an EPS (vs a full-page PS). For binary EPS the
// PostScript section starts at the LE uint32 offset stored at bytes 4..8.
function isEps(bytes: Uint8Array): boolean {
  let off = 0;
  if (DOS_EPS_MAGIC.every((b, i) => bytes[i] === b) && bytes.length > 8) {
    off = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  }
  if (off >= bytes.length) return false;
  return new TextDecoder().decode(bytes.slice(off, off + 256)).includes('EPSF-');
}

// shortcut: this Ghostscript build has no SVG device, so AI/EPS -> SVG is not
// offered; upgrade path is a Ghostscript build with gdevsvg compiled in.
async function gsConvert(bytes: Uint8Array, format: 'pdf' | 'png'): Promise<Blob> {
  // Loaded from the self-hosted copy under /gs/ (see scripts/copy-assets.mjs);
  // importing the npm specifier would bundle a duplicate 17 MB wasm.
  const gsUrl: string = '/gs/index.js';
  const gsMod = (await import(/* @vite-ignore */ gsUrl)) as typeof import('@wasmedia/wghostscript');
  const gs = await gsMod.initWGhostscript();
  // pdfwrite defaults to Letter with no page size set: EPS output ignores
  // %%BoundingBox (drawing shrunk in a corner) and PS that relies on its
  // header bounding box (InDesign spreads) gets clipped. Sizes set explicitly
  // in the PostScript (setpagedevice) still win per page.
  const bbox = boundingBoxSize(bytes);
  const extra: string[] = isEps(bytes)
    ? ['-dEPSCrop']
    : bbox && !(bbox.w === 612 && bbox.h === 792)
      ? [`-dDEVICEWIDTHPOINTS=${bbox.w}`, `-dDEVICEHEIGHTPOINTS=${bbox.h}`]
      : [];
  const outName = format === 'pdf' ? 'out.pdf' : 'out.png';
  const device =
    format === 'pdf' ? ['-sDEVICE=pdfwrite'] : ['-sDEVICE=pngalpha', '-r144', '-dFirstPage=1', '-dLastPage=1'];
  // Modern .ai files are PDF-based; name the input to match so the right
  // Ghostscript interpreter picks it up.
  const inputName = new TextDecoder().decode(bytes.slice(0, 4)) === '%PDF' ? 'input.pdf' : 'input.ps';
  const result = await gs.execute(
    ['-dNOPAUSE', '-dBATCH', '-dSAFER', '-dQUIET', ...extra, ...device, '-o', outName, inputName],
    new Map([[inputName, bytes]]),
  );
  const out = result.outputFiles.get(outName);
  if (result.exitCode !== 0 || !out) {
    throw new Error(`Ghostscript failed: ${result.stderr.trim() || `exit code ${result.exitCode}`}`);
  }
  return new Blob([out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer], {
    type: format === 'pdf' ? 'application/pdf' : 'image/png',
  });
}

async function renderPsdCanvas(bytes: Uint8Array): Promise<HTMLCanvasElement> {
  const ag = await import('ag-psd');
  ag.initializeCanvas((w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  });
  const psd = ag.readPsd(bytes.slice().buffer as ArrayBuffer);
  const canvas = document.createElement('canvas');
  canvas.width = psd.width;
  canvas.height = psd.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available in this browser');
  const imageData = ag.getCompositeImageData(psd);
  if (imageData && imageData.width > 0) {
    // ag-psd's PixelData is an ImageData at runtime; its type predates colorSpace.
    ctx.putImageData(imageData as unknown as ImageData, 0, 0);
  } else {
    // No merged composite in the file (some generators omit it): flatten the
    // visible layers source-over. shortcut: blend modes and group opacity
    // ignored; upgrade to canvas composite operations per layer if needed.
    let drawn = false;
    const drawLayers = (layers: NonNullable<typeof psd.children>) => {
      for (const layer of [...layers].reverse()) {
        if (layer.hidden) continue;
        if (layer.children) {
          drawLayers(layer.children);
          continue;
        }
        // readPsd (non-raw) decodes eagerly into layer.canvas; getLayerCanvas
        // only works off rawData. Prefer the decoded canvas.
        const layerCanvas = layer.canvas ?? ag.getLayerCanvas(layer);
        if (!layerCanvas) continue;
        const opacity = layer.opacity ?? 1; // ag-psd scale is 0..1 (older: 0..255)
        ctx.globalAlpha = opacity > 1 ? opacity / 255 : opacity;
        ctx.drawImage(layerCanvas, layer.left ?? 0, layer.top ?? 0);
        drawn = true;
      }
    };
    drawLayers(psd.children ?? []);
    ctx.globalAlpha = 1;
    if (!drawn) throw new Error('No visible composite image or layers in this PSD');
  }
  return canvas;
}

async function psdToPng(bytes: Uint8Array): Promise<Blob> {
  const canvas = await renderPsdCanvas(bytes);
  const png = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!png) throw new Error('PSD rendering failed');
  return png;
}

async function psdToPdf(bytes: Uint8Array): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib');
  const canvas = await renderPsdCanvas(bytes);
  const png = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!png) throw new Error('PSD rendering failed');
  const doc = await PDFDocument.create();
  const page = doc.addPage([canvas.width, canvas.height]);
  const embedded = await doc.embedPng(await png.arrayBuffer());
  page.drawImage(embedded, { x: 0, y: 0, width: canvas.width, height: canvas.height });
  const out = await doc.save();
  return new Blob([out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer], {
    type: 'application/pdf',
  });
}

async function convert(
  file: File,
  onProgress: ProgressFn,
  kind: 'ps' | 'psd',
  format: 'pdf' | 'png',
): Promise<ConvertResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const found = sniff(bytes);
  if (found !== kind) {
    throw new Error(
      kind === 'ps'
        ? 'This looks like a Photoshop file — use the PSD / PSB tools.'
        : 'This looks like a PostScript/Illustrator file — use the PS / EPS or AI / EPS tools.',
    );
  }
  onProgress(
    null,
    kind === 'ps' ? 'Converting with Ghostscript (~17 MB first use)…' : 'Reading Photoshop composite…',
  );
  const blob =
    kind === 'ps' ? await gsConvert(bytes, format) : format === 'png' ? await psdToPng(bytes) : await psdToPdf(bytes);
  return {
    blob,
    filename: replaceExt(file.name, format),
    note:
      kind === 'psd'
        ? 'Flattened composite only — layers are not preserved'
        : format === 'png'
          ? 'First page only, rendered at 144 dpi'
          : undefined,
  };
}

export function convertPsToPdf(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  return convert(file, onProgress, 'ps', 'pdf');
}

export function convertAiToPdf(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  return convert(file, onProgress, 'ps', 'pdf');
}

export function convertAiToPng(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  return convert(file, onProgress, 'ps', 'png');
}

export function convertPsdToPdf(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  return convert(file, onProgress, 'psd', 'pdf');
}

export function convertPsdToPng(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  return convert(file, onProgress, 'psd', 'png');
}
