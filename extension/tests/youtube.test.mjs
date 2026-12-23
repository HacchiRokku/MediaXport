import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectYouTubeFormats, videoIdFromUrl } from '../src/extractors/youtube.ts';

const fmt = (itag, mimeType, extra = {}) => ({
  itag,
  mimeType,
  url: `https://v${itag}.googlevideo.com/videoplayback?itag=${itag}`,
  bitrate: 1000,
  ...extra,
});

const playerResp = {
  streamingData: {
    formats: [fmt(18, 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', { height: 360 })],
    adaptiveFormats: [
      fmt(313, 'video/webm; codecs="vp9"', { height: 2160, bitrate: 18000000 }),
      fmt(137, 'video/mp4; codecs="avc1.640028"', { height: 1080, bitrate: 4300000, contentLength: '80000000' }),
      fmt(136, 'video/mp4; codecs="avc1.4d401f"', { height: 720, bitrate: 1000000, contentLength: '20000000' }),
      fmt(140, 'audio/mp4; codecs="mp4a.40.2"', { bitrate: 130000, contentLength: '3000000' }),
      fmt(251, 'audio/webm; codecs="opus"', { bitrate: 160000, contentLength: '4000000' }),
      // Ciphered entry must be skipped even if it looks best.
      { itag: 999, mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080, bitrate: 99999999, signatureCipher: 's=abc&sp=sig&url=https://x' },
    ],
  },
};

test('videoIdFromUrl handles watch, short, shorts, music shapes', () => {
  assert.equal(videoIdFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=9s'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFromUrl('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFromUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFromUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(videoIdFromUrl('https://www.youtube.com/feed/subscriptions'), null);
  assert.equal(videoIdFromUrl('not a url'), null);
});

test('mp4 selection: best AVC <=1080 + best MP4A audio, ciphered skipped', () => {
  const sel = selectYouTubeFormats(playerResp, 'mp4');
  assert.equal(sel.video.itag, 137);
  assert.equal(sel.audio.itag, 140);
});

test('mp4 selection steps down when 1080p would exceed the size cap', () => {
  const huge = {
    streamingData: {
      adaptiveFormats: [
        fmt(137, 'video/mp4; codecs="avc1.640028"', { height: 1080, bitrate: 4300000, contentLength: String(200 * 1024 * 1024) }),
        fmt(136, 'video/mp4; codecs="avc1.4d401f"', { height: 720, bitrate: 1000000, contentLength: '20000000' }),
        fmt(140, 'audio/mp4; codecs="mp4a.40.2"', { bitrate: 130000, contentLength: '3000000' }),
      ],
    },
  };
  assert.equal(selectYouTubeFormats(huge, 'mp4').video.itag, 136);
});

test('mp3 selection returns best MP4A audio only', () => {
  const sel = selectYouTubeFormats(playerResp, 'mp3');
  assert.equal(sel.audio.itag, 140);
  assert.equal(sel.video, undefined);
});

test('muxed-only response falls back to the single-file format', () => {
  const resp = { streamingData: { formats: playerResp.streamingData.formats, adaptiveFormats: [] } };
  assert.equal(selectYouTubeFormats(resp, 'mp4').muxed.itag, 18);
});
