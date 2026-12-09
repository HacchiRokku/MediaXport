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
