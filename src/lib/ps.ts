import { replaceExt } from './download';
import type { ConvertResult, ProgressFn } from './types';

// PS/EPS -> PDF via Ghostscript WASM (self-hosted under /gs/, ~17 MB,
// lazy-loaded) and PSD -> PDF via the flattened composite (ag-psd ->
// canvas -> pdf-lib). Input kind is sniffed by magic bytes, not by extension:
// %!PS / %!  = PostScript, 8BPS = Photoshop.
function sniff(bytes: Uint8Array): 'ps' | 'psd' {
  const head = new TextDecoder().decode(bytes.slice(0, 4));
  if (head.startsWith('%!PS') || head.startsWith('%!')) return 'ps';
  if (head === '8BPS') return 'psd';
  throw new Error('Unrecognised file — expected a PostScript (.ps/.eps) or Photoshop (.psd) file');
}

async function psToPdf(file: File): Promise<Blob> {
  // Loaded from the self-hosted copy under /gs/ (see scripts/copy-assets.mjs);
  // importing the npm specifier would bundle a duplicate 17 MB wasm.
  const gsUrl: string = '/gs/index.js';
  const gsMod = (await import(/* @vite-ignore */ gsUrl)) as typeof import('@wasmedia/wghostscript');
  const gs = await gsMod.initWGhostscript();
  const pdf = await gs.ops.psToPdf(new Uint8Array(await file.arrayBuffer()));
  return new Blob([pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer], {
    type: 'application/pdf',
  });
}

async function psdToPdf(file: File): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib');
  const ag = await import('ag-psd');
  ag.initializeCanvas((w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const psd = ag.readPsd(bytes.slice().buffer as ArrayBuffer);
  const imageData = ag.getCompositeImageData(psd);
  if (!imageData || imageData.width === 0) throw new Error('No visible composite image in this PSD');
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available in this browser');
  // ag-psd's PixelData is an ImageData at runtime; its type predates colorSpace.
  ctx.putImageData(imageData as unknown as ImageData, 0, 0);
  const png = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!png) throw new Error('PSD rendering failed');
  const doc = await PDFDocument.create();
  const page = doc.addPage([imageData.width, imageData.height]);
  const embedded = await doc.embedPng(await png.arrayBuffer());
  page.drawImage(embedded, { x: 0, y: 0, width: imageData.width, height: imageData.height });
  const out = await doc.save();
  return new Blob([out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer], {
    type: 'application/pdf',
  });
}

export async function convertPsToPdf(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  onProgress(null, kind === 'ps' ? 'Interpreting PostScript (Ghostscript, ~17 MB first use)…' : 'Reading PSD composite…');
  const blob = kind === 'ps' ? await psToPdf(file) : await psdToPdf(file);
  return {
    blob,
    filename: replaceExt(file.name, 'pdf'),
    note: kind === 'psd' ? 'Flattened composite only — PSD layers are not preserved' : undefined,
  };
}
