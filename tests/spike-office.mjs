// M3 spike gate: convert the 3 fixture files with reamkit in Node.
// Pass = each output starts with %PDF and is > 1 KB. Font auto-download
// (if any) is reported, not hidden.
import { readFile } from 'node:fs/promises';
import { Ream } from 'reamkit';

const files = ['sample.docx', 'sample.xlsx', 'sample.pptx'];
let fetches = 0;
const origFetch = globalThis.fetch;
globalThis.fetch = (...a) => { fetches++; return origFetch(...a); };

let failed = false;
for (const f of files) {
  const bytes = new Uint8Array(await readFile(new URL(`./fixtures/${f}`, import.meta.url)));
  const t0 = Date.now();
  try {
    const doc = Ream.parse(bytes);
    const { bytes: pdf, losses } = await doc.convertWithReport('pdf', { fileName: f });
    const head = new TextDecoder().decode(pdf.slice(0, 5));
    const ok = head === '%PDF-' && pdf.length > 1000;
    console.log(`${f}: format=${doc.format} pdf=${pdf.length}B ${((Date.now() - t0) / 1000).toFixed(1)}s losses=${losses?.length ?? '?'} ${ok ? 'OK' : 'FAIL'}`);
    if (!ok) failed = true;
  } catch (e) {
    failed = true;
    console.log(`${f}: ERROR ${e.message}`);
  }
}
console.log(`font/network fetches during conversion: ${fetches}`);
process.exit(failed ? 1 : 0);
