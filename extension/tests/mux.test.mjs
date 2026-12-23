import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchTracks, parseHlsMedia, parseMpd, resolveHlsPlan } from '../src/lib/mux.ts';

const MPD_TEMPLATE = `<?xml version="1.0" encoding="UTF-8"?>
<MPD mediaPresentationDuration="PT4S" type="static">
  <Period>
    <BaseURL>https://v.redd.it/xyz/</BaseURL>
    <AdaptationSet mimeType="video/mp4">
      <SegmentTemplate timescale="1000" startNumber="1" initialization="DASH_vid_$RepresentationID$/init.mp4" media="DASH_vid_$RepresentationID$/$Number%03d$.m4s">
        <SegmentTimeline><S t="0" d="1000" r="3"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="DASH_360" bandwidth="400000" width="640" height="360"/>
      <Representation id="DASH_720" bandwidth="1200000" width="1280" height="720"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4">
      <SegmentTemplate timescale="1000" startNumber="0" initialization="DASH_aud_$RepresentationID$/init.mp4" media="DASH_aud_$RepresentationID$/$Time$.m4s">
        <SegmentTimeline><S t="0" d="1000" r="3"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="AUDIO_128" bandwidth="128000"/>
    </AdaptationSet>
  </Period>
</MPD>`;

test('parseMpd picks best video rep and expands SegmentTemplate + timeline', () => {
  const plan = parseMpd(MPD_TEMPLATE, 'https://v.redd.it/xyz/DASHPlaylist.mpd');
  assert.equal(plan.video[0].url, 'https://v.redd.it/xyz/DASH_vid_DASH_720/init.mp4');
  assert.deepEqual(
    plan.video.slice(1).map((s) => s.url),
    [1, 2, 3, 4].map((n) => `https://v.redd.it/xyz/DASH_vid_DASH_720/${String(n).padStart(3, '0')}.m4s`),
  );
  assert.equal(plan.audio[0].url, 'https://v.redd.it/xyz/DASH_aud_AUDIO_128/init.mp4');
  assert.deepEqual(
    plan.audio.slice(1).map((s) => s.url),
    [0, 1000, 2000, 3000].map((t) => `https://v.redd.it/xyz/DASH_aud_AUDIO_128/${t}.m4s`),
  );
});

test('parseMpd handles SegmentList with mediaRange', () => {
  const mpd = `<?xml version="1.0"?>
<MPD><Period>
  <AdaptationSet mimeType="video/mp4">
    <SegmentList>
      <Initialization sourceURL="https://v.redd.it/abc/DASH_720.mp4" range="0-999"/>
      <Segment media="https://v.redd.it/abc/DASH_720.mp4" mediaRange="1000-1999"/>
      <Segment media="https://v.redd.it/abc/DASH_720.mp4" mediaRange="2000-2999"/>
    </SegmentList>
    <Representation id="720" bandwidth="800000"/>
  </AdaptationSet>
</Period></MPD>`;
  const plan = parseMpd(mpd, 'https://v.redd.it/abc/DASHPlaylist.mpd');
  assert.equal(plan.video.length, 3);
  assert.deepEqual(plan.video[1].range, [1000, 1999]);
  assert.equal(plan.audio, undefined);
});

test('parseMpd duration-based template without timeline', () => {
  const mpd = `<MPD mediaPresentationDuration="PT2S"><Period>
    <AdaptationSet mimeType="video/mp4">
      <SegmentTemplate timescale="90000" duration="90000" startNumber="1" initialization="init-$RepresentationID$.mp4" media="seg-$Number$.m4s"/>
      <Representation id="v1" bandwidth="10"/>
    </AdaptationSet></Period></MPD>`;
  const plan = parseMpd(mpd, 'https://cdn.example/playlist.mpd');
  assert.deepEqual(plan.video.map((s) => s.url), [
    'https://cdn.example/init-v1.mp4',
    'https://cdn.example/seg-1.m4s',
    'https://cdn.example/seg-2.m4s',
  ]);
});

const HLS_MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="audio",URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud"
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="aud"
high/index.m3u8
`;

const HLS_MEDIA = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MAP:URI="init.mp4"
#EXTINF:1.0,
seg1.m4s
#EXTINF:1.0,
seg2.m4s
#EXT-X-ENDLIST
`;

test('resolveHlsPlan picks best variant + linked audio rendition', async () => {
  const texts = new Map([
    ['https://v.redd.it/h/high/index.m3u8', HLS_MEDIA],
    ['https://v.redd.it/h/audio.m3u8', HLS_MEDIA.replaceAll('seg', 'a').replaceAll('init', 'ainit')],
  ]);
  const fetchFn = async (url) => ({
    ok: texts.has(url),
    text: async () => texts.get(url) ?? '',
  });
  const plan = await resolveHlsPlan(fetchFn, HLS_MASTER, 'https://v.redd.it/h/master.m3u8');
  assert.equal(plan.video[0].url, 'https://v.redd.it/h/high/init.mp4');
  assert.equal(plan.video[1].url, 'https://v.redd.it/h/high/seg1.m4s');
  assert.equal(plan.audio[0].url, 'https://v.redd.it/h/ainit.mp4');
});

test('parseHlsMedia carries EXT-X-BYTERANGE onto the next segment', () => {
  const refs = parseHlsMedia('#EXTM3U\n#EXT-X-BYTERANGE:100@200\nseg.ts\n', 'https://cdn.example/x/index.m3u8');
  assert.deepEqual(refs[0].range, [200, 299]);
});

test('fetchTracks concatenates in order and honors ranges', async () => {
  const buf = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const fetchFn = async (url, init) => {
    const range = init?.headers?.Range;
    assert.equal(range, 'bytes=2-5');
    return { ok: true, status: 206, arrayBuffer: async () => buf.buffer.slice(2, 6) };
  };
  const tracks = await fetchTracks({ video: [{ url: 'https://x/v.mp4', range: [2, 5] }] }, fetchFn);
  assert.deepEqual([...tracks.video], [2, 3, 4, 5]);
});
