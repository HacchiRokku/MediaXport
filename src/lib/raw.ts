import { convertImage } from './images.ts';
import { replaceExt } from './download.ts';
import type { ConvertResult, ProgressFn } from './types.ts';

// RAW (CR2/NEF/ARW/DNG/…) → PNG via the camera-embedded JPEG preview.
// Browsers cannot decode sensor RAW data, but nearly every RAW file
// carries a full JPEG preview (TIFF IFD `JPEGInterchangeFormat`, JPEG
// strips in DNG, or a boxed stream in CR3) — extract the largest one and
// re-encode it through the normal canvas path. shortcut: this is the
// camera's own preview render, not a demosaiced RAW conversion; upgrade
// path is a libraw-style WASM decoder if one ever fits the budget.

interface Candidate {
  bytes: Uint8Array;
  pixels: number;
}

/** Parse SOF0/SOF2 dimensions from a JPEG byte string; 0 when not found. */
function jpegPixels(b: Uint8Array): number {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 0;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return 0;
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return 0; // SOS/EOI before SOF
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return 0;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const h = (b[i + 5] << 8) | b[i + 6];
      const w = (b[i + 7] << 8) | b[i + 8];
      return w * h;
    }
    i += 2 + len;
  }
  return 0;
}

const TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

function tiffCandidates(bytes: Uint8Array): Candidate[] {
  const out: Candidate[] = [];
  if (bytes.length < 8) return out;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!le && !be) return out;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => (le ? dv.getUint16(o, true) : dv.getUint16(o, false));
  const u32 = (o: number) => (le ? dv.getUint32(o, true) : dv.getUint32(o, false));
  if (u16(2) !== 42) return out; // classic TIFF only; BigTIFF falls to scan

  const seen = new Set<number>();
  const walk = (off: number, depth: number) => {
    if (depth > 5 || off <= 0 || off + 2 > bytes.length || seen.has(off)) return;
    seen.add(off);
    const count = u16(off);
    let jpegOff = 0;
    let jpegLen = 0;
    let compression = 0;
    let stripOffsets: number[] = [];
    let stripCounts: number[] = [];
    for (let i = 0; i < count; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > bytes.length) return;
      const tag = u16(e);
      const type = u16(e + 2);
      const n = u32(e + 4);
      const valOff = e + 8;
      const size = (TYPE_SIZES[type] ?? 1) * n;
      const dataAt = size <= 4 ? valOff : u32(valOff);
      const readU32s = (): number[] => {
        const arr: number[] = [];
        for (let k = 0; k < n; k++) {
          const at = dataAt + k * 4;
          if (at + 4 <= bytes.length) arr.push(u32(at));
        }
        return arr;
      };
      if (tag === 0x0201) jpegOff = u32(valOff);
      else if (tag === 0x0202) jpegLen = u32(valOff);
      else if (tag === 0x0103) compression = u16(valOff);
      else if (tag === 0x0111) stripOffsets = type === 4 || type === 3 ? (type === 3 ? [u16(valOff)] : readU32s()) : readU32s();
      else if (tag === 0x0117) stripCounts = type === 3 ? [u16(valOff)] : readU32s();
      else if (tag === 0x014a) readU32s().forEach((s) => walk(s, depth + 1));
    }
    if (jpegOff > 0 && jpegLen > 0 && jpegOff + jpegLen <= bytes.length) {
      const jpg = bytes.subarray(jpegOff, jpegOff + jpegLen);
      out.push({ bytes: jpg, pixels: jpegPixels(jpg) });
    } else if (compression === 7 && stripOffsets.length && stripOffsets.length === stripCounts.length) {
      // DNG JPEG strips are fragments of one stream — concatenated they
      // reassemble into a decodable JPEG.
      const total = stripCounts.reduce((a, b) => a + b, 0);
      if (total > 0 && total <= bytes.length) {
        const joined = new Uint8Array(total);
        let at = 0;
        let ok = true;
        stripOffsets.forEach((so, i) => {
          if (so + stripCounts[i] > bytes.length) ok = false;
          joined.set(bytes.subarray(so, so + stripCounts[i]), at);
          at += stripCounts[i];
        });
        if (ok) out.push({ bytes: joined, pixels: jpegPixels(joined) });
      }
    }
    const next = off + 2 + count * 12;
    if (next + 4 <= bytes.length) walk(u32(next), depth + 1);
  };
  walk(u32(4), 0);
  return out.filter((c) => c.pixels > 0);
}

/** Brute-force fallback (e.g. CR3 boxes): largest SOI..EOI span carrying an SOF. */
function scanCandidates(bytes: Uint8Array): Candidate[] {
  const out: Candidate[] = [];
  let i = 0;
  while (i + 3 < bytes.length) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      let end = -1;
      for (let j = i + 3; j + 1 < bytes.length; j++) {
        if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
          end = j + 2;
          break;
        }
      }
      if (end > i + 8) {
        const jpg = bytes.subarray(i, end);
        const pixels = jpegPixels(jpg);
        if (pixels > 0) out.push({ bytes: jpg, pixels });
        i = end;
        continue;
      }
    }
    i++;
  }
  return out;
}

export function extractEmbeddedJpeg(bytes: Uint8Array): Uint8Array | null {
  const candidates = [...tiffCandidates(bytes), ...scanCandidates(bytes)];
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.pixels - a.pixels || b.bytes.length - a.bytes.length);
  return candidates[0].bytes;
}

export async function convertRawToPng(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  onProgress(null, 'Extracting the embedded JPEG preview…');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const jpeg = extractEmbeddedJpeg(bytes);
  if (!jpeg) {
    throw new Error(
      'No embedded JPEG preview found in this RAW file, and browsers can\'t decode sensor RAW data directly. Open it in your camera software to export.',
    );
  }
  const previewFile = new File([jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) as ArrayBuffer], replaceExt(file.name, 'jpg'), {
    type: 'image/jpeg',
  });
  const result = await convertImage(previewFile, 'png', 0.92, onProgress);
  return { ...result, note: 'Camera JPEG preview extracted — not a full demosaiced RAW conversion' };
}
