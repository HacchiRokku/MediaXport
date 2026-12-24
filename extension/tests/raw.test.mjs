import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractEmbeddedJpeg } from '../../src/lib/raw.ts';

// Minimal JPEG-shaped byte string: SOI + APP0 + SOF0(w×h) + EOI.
function fakeJpeg(w, h) {
  const bytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  bytes.push(0xff, 0xc0, 0x00, 0x11, 0x08, (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  bytes.push(0xff, 0xd9);
  return new Uint8Array(bytes);
}

function tiffWithJpeg(jpeg) {
  const buf = new Uint8Array(56 + jpeg.length);
  const dv = new DataView(buf.buffer);
  buf.set([0x49, 0x49, 0x2a, 0x00]); // little-endian TIFF
  dv.setUint32(4, 8, true);
  dv.setUint16(8, 1, true); // IFD0: 1 entry
  dv.setUint32(10, 3, true); // ImageWidth
  dv.setUint32(22, 26, true); // next IFD at 26
  dv.setUint16(26, 2, true); // IFD1: 2 entries
  dv.setUint32(28, 0x0201, true); // JPEGInterchangeFormat
  dv.setUint32(36, 56, true);
  dv.setUint32(40, 0x0202, true); // JPEGInterchangeFormatLength
  dv.setUint32(48, jpeg.length, true);
  buf.set(jpeg, 56);
  return buf;
}

test('extracts JPEG via TIFF JPEGInterchangeFormat', () => {
  const jpeg = fakeJpeg(6000, 4000);
  const out = extractEmbeddedJpeg(tiffWithJpeg(jpeg));
  assert.deepEqual([...out], [...jpeg]);
});

test('scan fallback finds the largest embedded JPEG', () => {
  const small = fakeJpeg(160, 120);
  const big = fakeJpeg(6000, 4000);
  const junk = new Uint8Array(64).fill(0xab);
  const blob = new Uint8Array([...junk, ...small, ...junk, ...big, ...junk]);
  const out = extractEmbeddedJpeg(blob);
  assert.deepEqual([...out], [...big]);
});

test('returns null when no JPEG preview exists', () => {
  assert.equal(extractEmbeddedJpeg(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])), null);
  assert.equal(extractEmbeddedJpeg(new Uint8Array(0)), null);
});
