import type { FontProvider, FontRequest } from 'reamkit';
import { replaceExt } from './download';
import type { ConvertResult, ProgressFn } from './types';

// DOCX/XLSX/PPTX -> PDF via reamkit (pure TS, no network, no WASM).
// Fonts: reamkit normally auto-downloads metric-compatible substitutes
// (Carlito/Caladea/Arimo/Tinos) from jsDelivr — that would break the
// local-only promise and cost ~55 s cold (see tests/spike-office.mjs).
// Instead this provider serves the same four families self-hosted under
// /fonts/ream/, fetched lazily from our own origin and cached.
const FAMILIES = ['carlito', 'caladea', 'arimo', 'tinos'] as const;

function familyKeyFor(name?: string) {
  const n = (name ?? '').toLowerCase();
  if (n.includes('cambria') || n.includes('georgia') || n.includes('garamond') || n.includes('times')) return 'caladea';
  if (n.includes('arial') || n.includes('helvetica') || n.includes('sans')) return 'arimo';
  if (n.includes('serif')) return 'caladea';
  return 'carlito';
}

function variantFor(bold: boolean, italic: boolean) {
  if (bold && italic) return '700Bold_Italic';
  if (bold) return '700Bold';
  if (italic) return '400Regular_Italic';
  return '400Regular';
}

const cache = new Map<string, Promise<Uint8Array>>();

async function loadFont(family: string, variant: string): Promise<Uint8Array> {
  const key = `${family}-${variant}`;
  if (!cache.has(key)) {
    cache.set(
      key,
      (async () => {
        const res = await fetch(`/fonts/ream/${family}-${variant}.ttf`);
        if (!res.ok) throw new Error(`font ${key} unavailable (${res.status})`);
        return new Uint8Array(await res.arrayBuffer());
      })(),
    );
  }
  return cache.get(key)!;
}

const localProvider: FontProvider = {
  id: 'mediaxport-local',
  async resolve(req: FontRequest) {
    const family = familyKeyFor(req.family);
    // Non-Latin scripts get the Latin face (missing glyphs are a recorded
    // loss by reamkit). Self-hosting CJK script fonts is a post-MVP add.
    const variant = req.script ? '400Regular' : variantFor(req.bold, req.italic);
    try {
      const bytes = await loadFont(family, variant);
      return { kind: 'bytes', bytes, faceName: family, providerId: 'mediaxport-local' };
    } catch {
      if (variant === '400Regular') throw new Error(`Could not load local font ${family}`);
      const bytes = await loadFont(family, '400Regular');
      return { kind: 'bytes', bytes, faceName: family, providerId: 'mediaxport-local' };
    }
  },
};

export async function convertOfficeToPdf(file: File, onProgress: ProgressFn): Promise<ConvertResult> {
  onProgress(null, 'Reading document…');
  const { Ream } = await import('reamkit');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = Ream.parse(bytes);
  onProgress(null, `Converting ${doc.format.toUpperCase()} → PDF…`);
  const { bytes: pdf, losses } = await doc.convertWithReport('pdf', {
    fontProviders: [localProvider],
    fileName: file.name,
  });
  const note =
    losses.length > 0
      ? `${losses.length} fidelity warning${losses.length === 1 ? '' : 's'} (some layout may differ from the original)`
      : undefined;
  return {
    blob: new Blob([pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer], {
      type: 'application/pdf',
    }),
    filename: replaceExt(file.name, 'pdf'),
    note,
  };
}

// Keep the family list referenced for future per-family expansion.
export const SELF_HOSTED_FONT_FAMILIES: readonly string[] = FAMILIES;
