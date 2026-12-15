import pytest

from app.extract import gallery_args, youtube_args
from app.security import ApiError, map_error, parse_cookies, sanitize_filename, validate_url


def test_validate_url_accepts_site_hosts():
    assert "youtube.com/watch" in validate_url("youtube", "https://www.youtube.com/watch?v=x")
    assert "youtu.be/abc" in validate_url("youtube", "youtu.be/abc")
    assert "music.youtube.com" in validate_url("youtube", "https://music.youtube.com/watch?v=x")
    assert "v.redd.it" in validate_url("reddit", "https://v.redd.it/abc")
    assert "pixiv.net" in validate_url("pixiv", "https://www.pixiv.net/en/artworks/123")


@pytest.mark.parametrize("site,url", [
    ("youtube", "https://vimeo.com/123"),
    ("youtube", "https://93.184.216.34/watch"),
    ("youtube", "https://youtube.com:8443/watch"),
    ("youtube", "https://user:pw@youtube.com/watch"),
    ("youtube", "ftp://youtube.com/watch"),
    ("tiktok", "https://youtube.com/watch?v=x"),
])
def test_validate_url_rejects(site, url):
    with pytest.raises(ApiError):
        validate_url(site, url)


COOKIES = (
    "# Netscape HTTP Cookie File\n"
    ".youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tabc123\n"
    "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tHSID\tdef456\n"
    ".example.com\tTRUE\t/\tFALSE\t1893456000\tOTHER\tzzz\n"
)


def test_parse_cookies_valid():
    text, rows = parse_cookies(COOKIES, "youtube")
    assert len(rows) == 3
    assert text.startswith("# Netscape HTTP Cookie File")  # required by yt-dlp's loader
    assert "SID\tabc123" in text
    assert "#HttpOnly_" not in text  # normalized: prefix stripped, row kept


def test_parse_cookies_domain_mismatch():
    with pytest.raises(ApiError) as e:
        parse_cookies(COOKIES, "instagram")
    assert e.value.code == "cookies_invalid"


def test_parse_cookies_garbage():
    with pytest.raises(ApiError):
        parse_cookies("not a cookie file\nsecond bad line\n", "youtube")


def test_parse_cookies_empty_is_ok():
    assert parse_cookies("", "youtube") == ("", [])


@pytest.mark.parametrize("stderr,used,code", [
    ("ERROR: Sign in to confirm you're not a bot", False, "login_required"),
    ("ERROR: Sign in to confirm you're not a bot", True, "extractor_broken"),
    ("This video is private", False, "private_or_unavailable"),
    ("Age-restricted video. Sign in to confirm your age", False, "age_restricted"),
    ("HTTP Error 429: Too Many Requests", False, "rate_limited"),
    ("Please log in to view this post", False, "login_required"),
    ("Unsupported URL: https://example.com/x", False, "extractor_broken"),
    ("PixivAuthenticationError: required", False, "login_required"),
    ("HTTP Error 403: Forbidden", True, "cookies_invalid"),
    ("This content is only available for registered users who follow this account. Use --cookies for the authentication.", False, "login_required"),
    ("This content may have been deleted or the account privacy has been changed", False, "private_or_unavailable"),
])
def test_map_error(stderr, used, code):
    assert map_error(stderr, cookies_used=used)[0] == code


def test_youtube_args_mp4_caps_1080p():
    args = youtube_args("mp4", "https://youtu.be/x", None)
    joined = " ".join(args)
    assert "height<=1080" in joined
    assert "--merge-output-format" in args


def test_youtube_args_mp3():
    args = youtube_args("mp3", "https://youtu.be/x", "/tmp/c.txt")
    assert "-x" in args
    assert args[args.index("--audio-format") + 1] == "mp3"
    assert "/tmp/c.txt" in args


def test_pixiv_gallery_args_ugoira():
    from pathlib import Path
    args = gallery_args("pixiv", "https://www.pixiv.net/en/artworks/1", None, Path("/tmp/jobs"))
    assert "pixiv.ugoira=mp4" in " ".join(args)


def test_sanitize_filename():
    assert sanitize_filename("../../etc/passwd") == "passwd"
    assert sanitize_filename('a/b:c*d?"e<f>g|h.mp4') == "b_c_d__e_f_g_h.mp4"
    assert sanitize_filename("") == "download"


def _info(streams, fmt):
    return {"streams": streams, "format": {"format_name": fmt}}


def test_classify_h264_aac():
    from app.probe import classify
    c = classify(_info([
        {"codec_type": "video", "codec_name": "h264", "disposition": {}},
        {"codec_type": "audio", "codec_name": "aac"},
    ], "mov,mp4,m4a"))
    assert c["has_video"] and c["has_audio"] and not c["is_image"]
    assert c["vcodec"] == "h264" and c["acodec"] == "aac"


def test_classify_vp9_opus():
    from app.probe import classify
    c = classify(_info([
        {"codec_type": "video", "codec_name": "vp9", "disposition": {}},
        {"codec_type": "audio", "codec_name": "opus"},
    ], "matroska,webm"))
    assert c["has_video"] and c["vcodec"] == "vp9" and c["acodec"] == "opus"


def test_classify_jpeg_is_image_not_video():
    from app.probe import classify
    c = classify(_info([
        {"codec_type": "video", "codec_name": "mjpeg", "disposition": {}},
    ], "image2"))
    assert c["is_image"] and not c["has_video"]


def test_classify_mp3_cover_art_not_video():
    from app.probe import classify
    c = classify(_info([
        {"codec_type": "video", "codec_name": "mjpeg", "disposition": {"attached_pic": 1}},
        {"codec_type": "audio", "codec_name": "mp3"},
    ], "mp3"))
    assert not c["has_video"] and c["has_audio"] and not c["is_image"]


def test_sniff_bytes():
    from app.probe import sniff_bytes
    assert sniff_bytes(b"#EXTM3U\n#EXTINF:10,\n") == "manifest"
    assert sniff_bytes(b"<!DOCTYPE html><html>") == "html"
    assert sniff_bytes(b"") == "empty"
    assert sniff_bytes(b"\x00\x00\x00\x18ftypmp42") is None


def test_youtube_args_prefers_h264_aac():
    args = youtube_args("mp4", "https://youtu.be/x", None)
    joined = " ".join(args)
    assert "vcodec^=avc1" in joined
    assert "acodec^=mp4a" in joined
    assert "-S" in args
    assert "mp4/mkv" in args
    assert "--remux-video" not in args


def test_finalize_rejects_audio_only_and_junk(tmp_path):
    import asyncio as _asyncio
    import shutil as _shutil
    import subprocess as _sp
    from types import SimpleNamespace

    if not (_shutil.which("ffmpeg") and _shutil.which("ffprobe")):
        pytest.skip("ffmpeg/ffprobe not available")
    from app.extract import finalize

    _sp.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:r=10",
             "-f", "lavfi", "-i", "sine=frequency=440", "-t", "0.5",
             "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
             str(tmp_path / "clip.mp4")], check=True)
    _sp.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440",
             "-t", "0.5", "-c:a", "aac", str(tmp_path / "audioonly.mp4")], check=True)
    (tmp_path / "zero.mp4").write_bytes(b"")
    (tmp_path / "list.m3u8").write_text("#EXTM3U\n#EXTINF:10,\nseg.ts\n")
    (tmp_path / "junk.part").write_bytes(b"partial")

    job = SimpleNamespace(workdir=tmp_path, fmt="mp4")
    kept = _asyncio.run(finalize(job))
    assert [p.name for p, _c in kept] == ["clip.mp4"]
    assert not (tmp_path / "audioonly.mp4").exists()
    assert not (tmp_path / "list.m3u8").exists()

    (tmp_path / "clip.mp4").unlink()
    (tmp_path / "onlyaudio.mp4").write_bytes(b"")
    _sp.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440",
             "-t", "0.5", "-c:a", "aac", str(tmp_path / "onlyaudio.mp4")], check=True)
    with pytest.raises(ApiError) as e:
        _asyncio.run(finalize(job))
    assert e.value.code == "no_video_stream"


def test_finalize_transcodes_vp9_webm_to_h264_mp4(tmp_path):
    import asyncio as _asyncio
    import shutil as _shutil
    import subprocess as _sp
    from types import SimpleNamespace

    if not (_shutil.which("ffmpeg") and _shutil.which("ffprobe")):
        pytest.skip("ffmpeg/ffprobe not available")
    enc = _sp.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True)
    if "libvpx-vp9" not in enc.stdout or "libx264" not in enc.stdout:
        pytest.skip("libvpx-vp9/libx264 encoder not available")
    from app.extract import finalize
    from app.probe import classify, probe

    src = tmp_path / "clip.webm"
    r = _sp.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=15",
                 "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1",
                 "-c:v", "libvpx-vp9", "-b:v", "200k", "-c:a", "libopus", str(src)],
                capture_output=True)
    if r.returncode != 0:
        pytest.skip("vp9 fixture generation failed")

    job = SimpleNamespace(workdir=tmp_path, fmt="mp4")
    kept = _asyncio.run(finalize(job))
    assert len(kept) == 1
    out, cls = kept[0]
    assert out.suffix == ".mp4"
    assert not src.exists()
    assert cls["vcodec"] == "h264" and cls["acodec"] == "aac"
    assert classify(_asyncio.run(probe(out)))["has_video"]


def test_fxtwitter_media_parser():
    from app.extract import _fxtwitter_media
    data = {"tweet": {"media": {"all": [
        {"type": "photo", "url": "https://pbs.twimg.com/media/X.jpg?name=small"},
        {"type": "video", "variants": [
            {"content_type": "video/mp4", "bitrate": 100, "url": "https://video.twimg.com/low.mp4"},
            {"content_type": "video/mp4", "bitrate": 2000, "url": "https://video.twimg.com/high.mp4"},
            {"content_type": "application/x-mpegURL", "url": "https://video.twimg.com/list.m3u8"},
        ]},
        {"type": "photo", "url": "https://pbs.twimg.com/media/Y.png?name=orig"},
    ]}}}
    out = _fxtwitter_media(data)
    assert out[0] == ("https://pbs.twimg.com/media/X.jpg?name=orig", ".jpg")
    assert out[1] == ("https://video.twimg.com/high.mp4", ".mp4")
    assert out[2][1] == ".png"
    assert _fxtwitter_media({}) == []


def test_fxtwitter_media_new_shape():
    from app.extract import _fxtwitter_media
    data = {"status": {"media": {"all": [
        {"type": "video", "url": "https://video.twimg.com/amplify_video/1/vid/avc1/3840x2160/x.mp4", "formats": [
            {"url": "https://video.twimg.com/a/1280x720/x.mp4", "bitrate": 2176000, "container": "mp4", "codec": "h264"},
            {"url": "https://video.twimg.com/a/3840x2160/x.mp4", "bitrate": 25128000, "container": "mp4", "codec": "h264"},
            {"url": "https://video.twimg.com/a/list.m3u8", "container": "m3u8"},
        ]},
    ]}}}
    assert _fxtwitter_media(data) == [("https://video.twimg.com/a/1280x720/x.mp4", ".mp4")]


def test_pixiv_page_urls_parser():
    from app.extract import _pixiv_page_urls
    body = [
        {"urls": {"original": "https://i.pximg.net/img-original/img/a_p0.jpg"}},
        {"urls": {"original": None}},
        {"urls": {}},
        {"urls": {"original": "https://i.pximg.net/img-original/img/a_p2.png"}},
    ]
    assert _pixiv_page_urls(body) == [
        "https://i.pximg.net/img-original/img/a_p0.jpg",
        "https://i.pximg.net/img-original/img/a_p2.png",
    ]
    assert _pixiv_page_urls(None) == []


def test_first_success_error_priority(tmp_path, monkeypatch):
    import asyncio as _asyncio
    from types import SimpleNamespace

    import app.extract as extract_mod
    from app.security import ApiError

    async def fake_run(job, args, timeout=None):
        code = args[0]
        raise ApiError(code, code, 422)

    monkeypatch.setattr(extract_mod, "_run", fake_run)
    job = SimpleNamespace(workdir=tmp_path)

    with pytest.raises(ApiError) as e:
        _asyncio.run(extract_mod._first_success(job, [["login_required"], ["extractor_broken"]]))
    assert e.value.code == "login_required"

    with pytest.raises(ApiError) as e:
        _asyncio.run(extract_mod._first_success(job, [["extractor_broken"], ["login_required"]]))
    assert e.value.code == "login_required"

    with pytest.raises(ApiError) as e:
        _asyncio.run(extract_mod._first_success(job, [["extractor_broken"], ["private_or_unavailable"]]))
    assert e.value.code == "private_or_unavailable"


def test_require_loopback():
    from app.auth import require_loopback
    require_loopback({}, "127.0.0.1")  # ok
    require_loopback({}, "::1")  # ok
    with pytest.raises(ApiError) as e:
        require_loopback({"x-forwarded-for": "203.0.113.9"}, "127.0.0.1")
    assert e.value.code == "browser_login_unavailable"
    with pytest.raises(ApiError):
        require_loopback({}, "203.0.113.9")


@pytest.mark.parametrize("site,url", [
    ("youtube", "https://www.youtube.com/@somechannel"),
    ("youtube", "https://www.youtube.com/channel/UC123"),
    ("youtube", "https://www.youtube.com/results?search_query=cats"),
    ("instagram", "https://www.instagram.com/someuser/"),
    ("facebook", "https://www.facebook.com/someuser"),
    ("facebook", "https://www.facebook.com/profile.php?id=123"),
    ("twitter", "https://x.com/someuser"),
    ("reddit", "https://www.reddit.com/user/someuser/"),
    ("tiktok", "https://www.tiktok.com/@someuser"),
    ("threads", "https://www.threads.net/@someuser"),
    ("pixiv", "https://www.pixiv.net/en/users/123"),
])
def test_validate_url_rejects_profile_pages(site, url):
    with pytest.raises(ApiError) as e:
        validate_url(site, url)
    assert e.value.code == "invalid_url"


@pytest.mark.parametrize("site,url", [
    ("youtube", "https://www.youtube.com/shorts/abc123"),
    ("youtube", "https://www.youtube.com/live/abc123"),
    ("instagram", "https://www.instagram.com/reel/AbC123/"),
    ("instagram", "https://www.instagram.com/p/AbC123/"),
    ("facebook", "https://www.facebook.com/watch?v=123"),
    ("facebook", "https://www.facebook.com/someuser/posts/pfbid123"),
    ("facebook", "https://fb.watch/abc123/"),
    ("twitter", "https://x.com/NASA/status/2042756933686337713"),
    ("reddit", "https://www.reddit.com/r/pics/comments/abc/title/"),
    ("reddit", "https://redd.it/abc123"),
    ("tiktok", "https://www.tiktok.com/@user/video/123"),
    ("tiktok", "https://vm.tiktok.com/abc123/"),
    ("threads", "https://www.threads.net/@user/post/abc123"),
    ("pixiv", "https://www.pixiv.net/en/artworks/60483553"),
])
def test_validate_url_accepts_post_shapes(site, url):
    assert validate_url(site, url) == url


def test_client_ip_ignores_spoofed_xff_without_trust_proxy(monkeypatch):
    from app import config
    from app.main import client_ip
    monkeypatch.setattr(config, "TRUST_PROXY", False)
    headers = {"x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "198.51.100.7"}
    assert client_ip(headers, "127.0.0.1") == "127.0.0.1"


def test_client_ip_honors_cf_only_with_trust_proxy(monkeypatch):
    from app import config
    from app.main import client_ip
    monkeypatch.setattr(config, "TRUST_PROXY", True)
    assert client_ip({"cf-connecting-ip": "198.51.100.7"}, "127.0.0.1") == "198.51.100.7"
    assert client_ip({"x-forwarded-for": "203.0.113.9, 10.0.0.1"}, "127.0.0.1") == "203.0.113.9"
    assert client_ip({}, "127.0.0.1") == "127.0.0.1"


def test_cookies_to_netscape_and_required():
    from app.auth import cookies_to_netscape, has_required
    cookies = [
        {"name": "sessionid", "value": "abc", "domain": ".instagram.com", "path": "/", "secure": True, "expires": 1893456000},
        {"name": "other", "value": "zzz", "domain": ".example.com", "path": "/", "secure": False, "expires": 0},
    ]
    assert has_required(cookies, "instagram")
    text = cookies_to_netscape(cookies, "instagram")
    assert text.startswith("# Netscape HTTP Cookie File")
    assert "sessionid\tabc" in text
    assert "example.com" not in text
    fb_one = [{"name": "c_user", "value": "1", "domain": ".facebook.com", "path": "/", "secure": True, "expires": 1}]
    fb_both = fb_one + [{"name": "xs", "value": "v", "domain": ".facebook.com", "path": "/", "secure": True, "expires": 1}]
    assert not has_required(fb_one, "facebook")
    assert has_required(fb_both, "facebook")


def test_generated_cookies_load_in_ytdlp_jar(tmp_path):
    yt_dlp_cookies = pytest.importorskip("yt_dlp.cookies")
    from app.auth import cookies_to_netscape
    from app.security import parse_cookies

    cookies = [{"name": "sessionid", "value": "abc%3Axyz", "domain": ".instagram.com",
                "path": "/", "secure": True, "expires": 1893456000, "httpOnly": True}]
    for text in (cookies_to_netscape(cookies, "instagram"),
                 parse_cookies(cookies_to_netscape(cookies, "instagram"), "instagram")[0]):
        jar_file = tmp_path / "cookies.txt"
        jar_file.write_text(text, encoding="utf-8")
        jar = yt_dlp_cookies.YoutubeDLCookieJar(str(jar_file))
        jar.load()
        assert any(c.name == "sessionid" and c.value == "abc%3Axyz" for c in jar)


def test_flatten_workdir_moves_nested_files(tmp_path):
    from app.extract import _flatten_workdir, media_files
    nested = tmp_path / "twitter" / "NASA"
    nested.mkdir(parents=True)
    (nested / "clip.mp4").write_bytes(b"x")
    (nested / "note.json").write_text("{}")
    (tmp_path / "top.mp4").write_bytes(b"y")
    _flatten_workdir(tmp_path)
    names = sorted(p.name for p in media_files(tmp_path))
    assert names == ["clip.mp4", "top.mp4"]
    assert not (tmp_path / "twitter").exists()


def test_find_chrome_env_override(monkeypatch):
    import sys
    from app.auth import find_chrome
    monkeypatch.setenv("CHROME_PATH", sys.executable)
    assert find_chrome() == sys.executable


def test_first_success_clears_failed_attempt_leftovers(tmp_path, monkeypatch):
    import asyncio as _asyncio
    from types import SimpleNamespace

    import app.extract as extract_mod

    calls = {"n": 0}

    async def fake_run(job, args, timeout=None):
        calls["n"] += 1
        if calls["n"] == 1:
            (job.workdir / "leftover.jpg").write_bytes(b"x")
            raise ApiError("extractor_broken", "boom", 422)

    monkeypatch.setattr(extract_mod, "_run", fake_run)
    job = SimpleNamespace(workdir=tmp_path)
    with pytest.raises(ApiError) as e:
        _asyncio.run(extract_mod._first_success(job, [["a"], ["b"]]))
    assert e.value.code == "extractor_broken"
    assert not (tmp_path / "leftover.jpg").exists()


def test_build_archive_zip_contents(tmp_path):
    import zipfile
    from types import SimpleNamespace

    from app.jobs import JobManager

    (tmp_path / "a.jpg").write_bytes(b"aaa")
    (tmp_path / "b.jpg").write_bytes(b"bbb")
    job = SimpleNamespace(workdir=tmp_path, files=[{"name": "a.jpg"}, {"name": "b.jpg"}])
    archive = JobManager().build_archive(job)
    with zipfile.ZipFile(archive) as zf:
        assert zf.namelist() == ["a.jpg", "b.jpg"]
        assert zf.read("a.jpg") == b"aaa"


@pytest.mark.parametrize("url", [
    "http://127.0.0.1/x.jpg",
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.5/x.jpg",
    "http://[::1]/x.jpg",
])
def test_public_host_guard_blocks_private(url):
    from app.extract import _assert_public_host

    with pytest.raises(ApiError):
        _assert_public_host(url)


def test_public_host_guard_allows_public_ip():
    from app.extract import _assert_public_host

    _assert_public_host("https://8.8.8.8/x.mp4")  # no raise
