import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractReddit } from '../src/extractors/reddit.ts';

const videoPost = {
  id: 'abc123',
  media: {
    reddit_video: {
      dash_url: 'https://v.redd.it/abc123/DASHPlaylist.mpd',
      hls_url: 'https://v.redd.it/abc123/hls.m3u8',
      fallback_url: 'https://v.redd.it/abc123/DASH_360.mp4',
    },
  },
};

function fakeCtx(redirectTo) {
  const calls = [];
  return {
    calls,
    fetch: async (url) => {
      calls.push(url);
      if (url.includes('.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ data: { children: [{ data: videoPost }] } }],
        };
      }
      return { ok: true, status: 200, url: redirectTo };
    },
  };
}

test('reddit /s/ share link resolves via redirect to the canonical post', async () => {
  const ctx = fakeCtx('https://www.reddit.com/r/PinayMilkFactory/comments/abc123/some_title/');
  const items = await extractReddit(ctx, 'https://www.reddit.com/r/PinayMilkFactory/s/YDCWXeqvYZ');
  assert.equal(ctx.calls[1], 'https://www.reddit.com/r/PinayMilkFactory/comments/abc123/some_title.json?raw_json=1');
  assert.equal(items[0].mux, 'dash');
  assert.equal(items[0].url, 'https://v.redd.it/abc123/DASHPlaylist.mpd');
  assert.equal(items[0].filename, 'reddit_abc123.mp4');
});

test('reddit redd.it shortlink resolves via redirect', async () => {
  const ctx = fakeCtx('https://www.reddit.com/r/test/comments/abc123/title/');
  const items = await extractReddit(ctx, 'https://redd.it/abc123');
  assert.equal(items[0].mux, 'dash');
});

test('reddit canonical comments URL skips redirect resolution', async () => {
  const ctx = fakeCtx('https://should-not-be-used.example/');
  const items = await extractReddit(ctx, 'https://old.reddit.com/r/test/comments/abc123/title/');
  assert.equal(ctx.calls.length, 1);
  assert.match(ctx.calls[0], /^https:\/\/www\.reddit\.com\/r\/test\/comments\/abc123\/title\.json/);
  assert.equal(items[0].mux, 'dash');
});

test('reddit non-post page ends at unsupported', async () => {
  const ctx = fakeCtx('https://www.reddit.com/r/test/');
  await assert.rejects(
    extractReddit(ctx, 'https://www.reddit.com/r/test/'),
    (e) => e.code === 'unsupported',
  );
});

test('reddit direct i.redd.it image returns itself', async () => {
  const ctx = fakeCtx('');
  const items = await extractReddit(ctx, 'https://i.redd.it/xyz789.jpg');
  assert.equal(items[0].kind, 'image');
  assert.equal(items[0].filename, 'reddit_xyz789.jpg');
  assert.equal(ctx.calls.length, 0);
});
