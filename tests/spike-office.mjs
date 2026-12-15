// Office gate: convert the 3 fixture files with reamkit in Node, mirroring
// src/lib/office.ts (local font provider over public/fonts/ream/*.ttf).
// Pass = each output starts with %PDF and is > 1 KB, and conversion makes
// zero network fetches (the app must stay local-only).
import { readFile } from 'node:fs/promises';
import { Ream } from 'reamkit';

let fetches = 0;
globalThis.fetch = (...a) => {
  fetches++;
  throw new Error(`network fetch during office conversion: ${a[0]}`);
};

// Mirror of office.ts family/variant mapping + fs-backed loadFont.
function familyKeyFor(name) {
  const n = (name ?? '').toLowerCase();
  if (n.includes('cambria') || n.includes('georgia') || n.includes('garamond') || n.includes('times')) return 'caladea';
  if (n.includes('arial') || n.includes('helvetica') || n.includes('sans')) return 'arimo';
  if (n.includes('serif')) return 'caladea';
  return 'carlito';
}
function variantFor(bold, italic) {
  if (bold && italic) return '700Bold_Italic';
  if (bold) return '700Bold';
  if (italic) return '400Regular_Italic';
  return '400Regular';
}
const cache = new Map();
async function loadFont(family, variant) {
  const key = `${family}-${variant}`;
  if (!cache.has(key)) {
    cache.set(
      key,
      readFile(new URL(`../public/fonts/ream/${family}-${variant}.ttf`, import.meta.url)).then(
        (b) => new Uint8Array(b),
      ),
    );
  }
  return cache.get(key);
}
const localProvider = {
  id: 'mediaxport-local',
  async resolve(req) {
    const family = familyKeyFor(req.family);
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

const files = ['sample.docx', 'sample.xlsx', 'sample.pptx'];
let failed = false;
for (const f of files) {
  const bytes = new Uint8Array(await readFile(new URL(`./fixtures/${f}`, import.meta.url)));
  const t0 = Date.now();
  try {
    const doc = Ream.parse(bytes);
    const { bytes: pdf, losses } = await doc.convertWithReport('pdf', {
      fontProviders: [localProvider],
      fileName: f,
    });
    const head = new TextDecoder().decode(pdf.slice(0, 5));
    const ok = head === '%PDF-' && pdf.length > 1000;
    console.log(`${f}: format=${doc.format} pdf=${pdf.length}B ${((Date.now() - t0) / 1000).toFixed(1)}s losses=${losses?.length ?? '?'} ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) failed = true;
  } catch (e) {
    failed = true;
    console.log(`${f}: ERROR ${e.message}`);
  }
}
console.log(`network fetches during conversion: ${fetches}`);
if (fetches > 0) failed = true;
process.exit(failed ? 1 : 0);
