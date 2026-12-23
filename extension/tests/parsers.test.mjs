import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fxtwitterMedia,
  pixivPageUrls,
  redditPostMedia,
  scanImageCandidates,
  scanVideoUrls,
  tiktokMediaFromData,
  xMediaFromHtml,
} from '../src/lib/parsers.ts';

test('fxtwitter old shape (tweet.variants)', () => {
  const data = {
    tweet: {
      media: {
        all: [
          { type: 'photo', url: 'https://pbs.twimg.com/media/X.jpg?name=small' },
          {
            type: 'video',
            variants: [
              { content_type: 'video/mp4', bitrate: 100, url: 'https://video.twimg.com/low.mp4' },
              { content_type: 'video/mp4', bitrate: 2000, url: 'https://video.twimg.com/high.mp4' },
            ],
          },
        ],
      },
    },
  };
  const out = fxtwitterMedia(data);
  assert.equal(out[0].url, 'https://pbs.twimg.com/media/X.jpg?name=orig');
  assert.equal(out[1].url, 'https://video.twimg.com/high.mp4');
});

test('fxtwitter new shape (status.formats, cap ~12Mbps)', () => {
  const data = {
    status: {
      media: {
        all: [
          {
            type: 'video',
            url: 'https://video.twimg.com/amplify_video/1/vid/avc1/3840x2160/x.mp4',
            formats: [
              { url: 'https://video.twimg.com/a/1280x720/x.mp4', bitrate: 2176000, container: 'mp4' },
              { url: 'https://video.twimg.com/a/3840x2160/x.mp4', bitrate: 25128000, container: 'mp4' },
              { url: 'https://video.twimg.com/a/list.m3u8', container: 'm3u8' },
            ],
          },
        ],
      },
    },
  };
  assert.deepEqual(fxtwitterMedia(data), [
    { url: 'https://video.twimg.com/a/1280x720/x.mp4', filename: 'tweet_video_0.mp4', kind: 'video' },
  ]);
  assert.deepEqual(fxtwitterMedia({}), []);
});

test('pixiv page urls', () => {
  const body = [
    { urls: { original: 'https://i.pximg.net/img-original/img/a_p0.jpg' } },
    { urls: { original: null } },
    { urls: { original: 'https://i.pximg.net/img-original/img/a_p2.png' } },
  ];
  assert.deepEqual(pixivPageUrls(body), [
    'https://i.pximg.net/img-original/img/a_p0.jpg',
    'https://i.pximg.net/img-original/img/a_p2.png',
  ]);
  assert.deepEqual(pixivPageUrls(null), []);
});

test('reddit gallery + image + dash detection', () => {
  const gallery = redditPostMedia({
    id: 'abc',
    media_metadata: {
      m1: { s: { u: 'https://i.redd.it/m1.jpg?width=100&amp;height=50' } },
      m2: { s: { gif: 'https://i.redd.it/m2.gif' } },
    },
    gallery_data: { items: [{ media_id: 'm1' }, { media_id: 'm2' }] },
  });
  assert.equal(gallery.items.length, 2);
  assert.equal(gallery.items[0].url, 'https://i.redd.it/m1.jpg?width=100&height=50');

  const single = redditPostMedia({ id: 'x1', post_hint: 'image', url_overridden_by_dest: 'https://i.redd.it/x1.jpg' });
  assert.equal(single.items[0].kind, 'image');

  const video = redditPostMedia({
    id: 'v1',
    media: { reddit_video: { fallback_url: 'https://v.redd.it/v1/DASH_360.mp4' } },
  });
  assert.equal(video.video.fallbackUrl, 'https://v.redd.it/v1/DASH_360.mp4');

  // Video only under secure_media, with DASH + HLS manifests present.
  const secure = redditPostMedia({
    id: 'v2',
    secure_media: {
      reddit_video: {
        fallback_url: 'https://v.redd.it/v2/DASH_360.mp4',
        dash_url: 'https://v.redd.it/v2/DASHPlaylist.mpd',
        hls_url: 'https://v.redd.it/v2/hls.m3u8',
      },
    },
  });
  assert.equal(secure.video.dashUrl, 'https://v.redd.it/v2/DASHPlaylist.mpd');
  assert.equal(secure.video.hlsUrl, 'https://v.redd.it/v2/hls.m3u8');

  // External image post (dest is a direct image file off-reddit).
  const external = redditPostMedia({
    id: 'x2',
    post_hint: 'link',
    url_overridden_by_dest: 'https://example.com/pic.png?size=large',
  });
  assert.equal(external.items[0].kind, 'image');
});

test('tiktok data search finds downloadAddr and slideshow images', () => {
  const video = tiktokMediaFromData({
    ItemModule: { '1': { video: { downloadAddr: 'https://v16.tiktokcdn.com/video.mp4' } } },
  });
  assert.equal(video[0].kind, 'video');

  const images = tiktokMediaFromData({
    ItemModule: { '1': { imagePost: { images: [{ urlList: ['https://p16.tiktokcdn.com/a.jpg'] }, { urlList: ['https://p16.tiktokcdn.com/b.jpg'] }] } } },
  });
  assert.equal(images.length, 2);
  assert.equal(images[0].kind, 'image');
});

test('xMediaFromHtml reads video_info variants and photos from page JSON', () => {
  const html = '<script>{"video_info":{"aspect_ratio":[16,9],"variants":[{"content_type":"application\\/x-mpegURL","url":"https:\\/\\/video.twimg.com\\/x\\/playlist.m3u8"},{"content_type":"video\\/mp4","bitrate":832000,"url":"https:\\/\\/video.twimg.com\\/amplify_video\\/1\\/vid\\/1280x720\\/low.mp4?tag=14"},{"content_type":"video\\/mp4","bitrate":21600000,"url":"https:\\/\\/video.twimg.com\\/amplify_video\\/1\\/vid\\/2560x1440\\/high.mp4?tag=14"}]},"extended_entities":{"media":[{"media_url_https":"https:\\/\\/pbs.twimg.com\\/media\\/ABC.jpg?name=small"}]}}</script>';
  const out = xMediaFromHtml(html);
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, 'video');
  assert.ok(out[0].url.includes('low.mp4'));
  assert.equal(out[1].kind, 'image');
  assert.ok(out[1].url.includes('ABC.jpg?name=orig'));
});

test('scanVideoUrls picks largest video_versions entry first (IG reel shape)', () => {
  const html = 'prefix "video_versions":[{"type":101,"url":"https:\\/\\/fbcdn.example\\/low.mp4?oe=1","width":480,"height":854},{"type":102,"url":"https:\\/\\/fbcdn.example\\/high.mp4?oe=2","width":720,"height":1280},{"type":103,"url":"https:\\/\\/fbcdn.example\\/high.mp4?oe=2","width":720,"height":1280}] suffix "video_url":"https:\\/\\/fbcdn.example\\/other.mp4"';
  const vids = scanVideoUrls([html]);
  assert.equal(vids[0], 'https://fbcdn.example/high.mp4?oe=2');
  assert.equal(vids.length, 2);
});

test('scan helpers find video_url and largest image candidate', () => {
  const html = '<script>{"video_url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/clip.mp4?x=1","image_versions2":{"candidates":[{"width":640,"height":640,"url":"https:\\/\\/scontent.cdninstagram.com\\/small.jpg"},{"width":1080,"height":1080,"url":"https:\\/\\/scontent.cdninstagram.com\\/big.jpg"}]}}</script>';
  const vids = scanVideoUrls([html]);
  assert.equal(vids[0], 'https://scontent.cdninstagram.com/v/clip.mp4?x=1');
  const imgs = scanImageCandidates([html]);
  assert.equal(imgs[0].url, 'https://scontent.cdninstagram.com/big.jpg');
});
