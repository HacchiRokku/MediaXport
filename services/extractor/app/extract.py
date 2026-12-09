import asyncio
import json
import os
import re
import shutil
import signal
import sys
import urllib.parse
import urllib.request
from pathlib import Path

from .config import JOB_TIMEOUT_SEC, MAX_FILE_MB, TRANSCODE_MAX_MB, TRANSCODE_TIMEOUT_SEC
from .probe import JUNK_SUFFIXES, classify, probe, sniff_bytes, sniff_kind
from .security import ApiError, map_error, sanitize_filename

_EXCLUDE = {"cookies.txt", "archive.zip", "probe.txt"}

FINALIZE_ERRORS = {
    "no_video_stream": "This link only contains audio — there was no video to download.",
    "incompatible_codec": "The source only offers VP9/AV1 video, which most MP4 players can't play. Try the original WebM or a different link.",
    "manifest_not_media": "The source returned a streaming playlist (.m3u8), not a video file.",
    "empty_output": "The extractor produced an empty file.",
    "output_not_media": "The extractor produced a file that isn't playable media.",
    "transcode_failed": "The source video couldn't be converted to a playable MP4.",
}
_REASON_PRIORITY = ["no_video_stream", "manifest_not_media", "incompatible_codec", "empty_output", "output_not_media"]
_UA = "mediaxport-extractor/0.1 (local media downloader)"


def media_files(workdir: Path) -> list[Path]:
    if not workdir.exists():
        return []
    return sorted(
        p for p in workdir.iterdir()
        if p.is_file()
        and p.name not in _EXCLUDE
        and not p.name.startswith(".")
        and p.suffix.lower() not in JUNK_SUFFIXES
    )


def _js_runtime_args() -> list[str]:
    if shutil.which("deno"):
        return ["--js-runtimes", "deno"]
    if shutil.which("node"):
        return ["--js-runtimes", "node"]
    return []


def _cookies_args(cookies_path) -> list[str]:
    return ["--cookies", str(cookies_path)] if cookies_path else []


def youtube_args(fmt: str, url: str, cookies_path) -> list[str]:
    common = [
        sys.executable, "-m", "yt_dlp", "--no-playlist", "--restrict-filenames",
        "-o", "%(title).150B [%(id)s].%(ext)s",
        *_js_runtime_args(), *_cookies_args(cookies_path),
    ]
    if fmt == "mp3":
        return common + ["-x", "--audio-format", "mp3", "--audio-quality", "0", url]
    fmt_select = (
        "bv*[vcodec^=avc1][height<=1080]+ba[acodec^=mp4a]"
        "/b[vcodec^=avc1][height<=1080]/bv*[height<=1080]+ba/b[height<=1080]"
    )
    return common + [
        "-f", fmt_select,
        "-S", "vcodec:h264,res,acodec:aac",
        "--merge-output-format", "mp4/mkv",
        url,
    ]


def ytdlp_args(url: str, cookies_path) -> list[str]:
    return [
        sys.executable, "-m", "yt_dlp", "--restrict-filenames",
        "-o", "%(title).150B [%(id)s].%(ext)s",
        *_js_runtime_args(), *_cookies_args(cookies_path),
        "-S", "vcodec:h264,acodec:aac",
        "--merge-output-format", "mp4/mkv",
        url,
    ]


def gallery_args(site: str, url: str, cookies_path, workdir: Path) -> list[str]:
    args = [sys.executable, "-m", "gallery_dl", "--dest", str(workdir)]
    if site == "pixiv":
        args += ["-o", "pixiv.ugoira=mp4"]
    args += _cookies_args(cookies_path)
    args.append(url)
    return args


async def _spawn(job, args: list[str], timeout: float = JOB_TIMEOUT_SEC) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        cwd=str(job.workdir),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
        limit=10 * 1024 * 1024,
    )
    lines: list[str] = []

    async def read_stderr() -> None:
        while True:
            raw = await proc.stderr.readline()
            if not raw:
                break
            text = raw.decode("utf-8", "replace").rstrip("\n")
            lines.append(text)
            m = re.search(r"\[download\]\s+(\d+(?:\.\d+)?)%", text)
            if m:
                try:
                    job.progress = float(m.group(1))
                except ValueError:
                    pass

    reader = asyncio.create_task(read_stderr())

    async def _kill() -> None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            pass
        try:
            await proc.wait()
        except Exception:
            pass
        reader.cancel()

    try:
        await asyncio.wait_for(asyncio.gather(reader, proc.wait()), timeout=timeout)
    except TimeoutError:
        await _kill()
        raise ApiError("timeout", "Extraction took too long; try a shorter video.", 422)
    except BaseException:
        await _kill()
        raise
    return proc.returncode or 0, "\n".join(lines[-300:])


async def _run(job, args: list[str]) -> None:
    code, log = await _spawn(job, args)
    if code != 0:
        err_code, message = map_error(log, cookies_used=job.cookies_path is not None)
        raise ApiError(err_code, message, 422)


async def _has_real_video(job) -> bool:
    for p in media_files(job.workdir):
        if sniff_kind(p) in ("manifest", "html", "empty"):
            continue
        if classify(await probe(p))["has_video"]:
            return True
    return False


async def _first_success(job, argsets: list[list[str]], require_video: bool = False) -> None:
    last: ApiError | None = None
    for args in argsets:
        try:
            await _run(job, args)
        except ApiError as e:
            last = e
            continue
        if not media_files(job.workdir):
            last = ApiError("extractor_broken", "The extractor produced no files for this post.", 422)
            continue
        if require_video and not await _has_real_video(job):
            last = ApiError("no_video_stream", FINALIZE_ERRORS["no_video_stream"], 422)
            continue
        return
    raise last or ApiError("extractor_broken", "Extraction failed.", 422)


def _fetch_sync(url: str, headers: dict, cap: int) -> bytes:
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read(cap + 1)


def _download_sync(url: str, dest: Path, cap_bytes: int) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": _UA})
    written = 0
    with urllib.request.urlopen(req, timeout=60) as resp:
        ctype = (resp.headers.get_content_type() or "").lower()
        if ctype == "text/html" or "mpegurl" in ctype:
            raise ApiError("manifest_not_media", FINALIZE_ERRORS["manifest_not_media"], 422)
        with open(dest, "wb") as f:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > cap_bytes:
                    raise ApiError("file_too_large", "A file exceeded the size limit.", 422)
                f.write(chunk)
    kind = sniff_kind(dest)
    if kind == "manifest":
        dest.unlink(missing_ok=True)
        raise ApiError("manifest_not_media", FINALIZE_ERRORS["manifest_not_media"], 422)
    if kind == "html":
        dest.unlink(missing_ok=True)
        raise ApiError("output_not_media", FINALIZE_ERRORS["output_not_media"], 422)
    if kind == "empty":
        dest.unlink(missing_ok=True)
        raise ApiError("empty_output", FINALIZE_ERRORS["empty_output"], 422)


async def _transcode(job, src: Path) -> tuple[Path | None, str]:
    if src.stat().st_size > TRANSCODE_MAX_MB * 1024 * 1024:
        return None, "incompatible_codec"
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None, "incompatible_codec"
    out = job.workdir / (src.stem + ".mp4")
    if out.exists():
        out = job.workdir / (src.stem + "_converted.mp4")
    args = [
        ffmpeg, "-y", "-i", str(src),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
        "-c:a", "aac", "-b:a", "160k",
        "-movflags", "+faststart", str(out),
    ]
    try:
        code, _log = await _spawn(job, args, timeout=TRANSCODE_TIMEOUT_SEC)
    except ApiError:
        out.unlink(missing_ok=True)
        return None, "transcode_failed"
    if code != 0 or not out.exists() or out.stat().st_size == 0:
        out.unlink(missing_ok=True)
        return None, "transcode_failed"
    src.unlink(missing_ok=True)
    return out, ""


async def finalize(job) -> list[tuple[Path, dict | None]]:
    """Validate engine outputs with ffprobe; transcode MP4 jobs to h264/aac.

    Returns kept (path, classification) pairs. Raises ApiError with the most
    specific reason when nothing playable remains. Never leaves a broken
    .mp4 behind for fmt=mp4 jobs.
    """
    reasons: list[str] = []
    kept: list[tuple[Path, dict | None]] = []
    have_probe = shutil.which("ffprobe") is not None
    for p in media_files(job.workdir):
        kind = sniff_kind(p)
        if kind == "empty":
            p.unlink(missing_ok=True)
            reasons.append("empty_output")
            continue
        if kind == "manifest":
            p.unlink(missing_ok=True)
            reasons.append("manifest_not_media")
            continue
        if kind == "html":
            p.unlink(missing_ok=True)
            reasons.append("output_not_media")
            continue
        if not have_probe:
            kept.append((p, None))
            continue
        cls = classify(await probe(p))
        if job.fmt == "mp4":
            if cls["is_image"]:
                p.unlink(missing_ok=True)
                reasons.append("output_not_media")
                continue
            if not cls["has_video"]:
                p.unlink(missing_ok=True)
                reasons.append("no_video_stream")
                continue
            if cls["vcodec"] != "h264" or cls["acodec"] not in ("aac", None):
                out, reason = await _transcode(job, p)
                if out is None:
                    p.unlink(missing_ok=True)
                    reasons.append(reason or "incompatible_codec")
                    continue
                cls2 = classify(await probe(out))
                if not cls2["has_video"] or cls2["vcodec"] != "h264":
                    out.unlink(missing_ok=True)
                    reasons.append("incompatible_codec")
                    continue
                kept.append((out, cls2))
                continue
            kept.append((p, cls))
        else:
            if cls["has_video"] or cls["has_audio"] or cls["is_image"]:
                kept.append((p, cls))
            else:
                p.unlink(missing_ok=True)
                reasons.append("output_not_media")
    if not kept:
        code = next((c for c in _REASON_PRIORITY if c in reasons), "output_not_media")
        raise ApiError(code, FINALIZE_ERRORS[code], 422)
    return kept


async def _reddit_direct(job) -> bool:
    """Image/gallery posts via public post JSON. Video returns False (yt-dlp merges DASH)."""
    path = urllib.parse.urlparse(job.url).path.rstrip("/")
    if "/comments/" not in path:
        return False
    api = "https://www.reddit.com" + path + ".json?raw_json=1"
    try:
        raw = await asyncio.to_thread(_fetch_sync, api, {"User-Agent": _UA}, 5 * 1024 * 1024)
        data = json.loads(raw.decode("utf-8", "replace"))
        post = data[0]["data"]["children"][0]["data"]
    except Exception:
        return False
    cap = MAX_FILE_MB * 1024 * 1024
    meta = post.get("media_metadata") or {}
    if meta:
        items = (post.get("gallery_data") or {}).get("items") or []
        order = [x.get("media_id") for x in items if x.get("media_id")] or list(meta.keys())
        count = 0
        for mid in order[:100]:
            src = ((meta.get(mid) or {}).get("s") or {})
            url = src.get("u") or src.get("gif") or src.get("mp4")
            if not url:
                continue
            url = url.replace("&amp;", "&")
            ext = Path(urllib.parse.urlparse(url).path).suffix or ".jpg"
            dest = job.workdir / sanitize_filename(f"reddit_{mid}{ext}")
            await asyncio.to_thread(_download_sync, url, dest, cap)
            count += 1
        return count > 0
    dest_url = post.get("url_overridden_by_dest", "")
    if post.get("post_hint") == "image" or "i.redd.it" in dest_url:
        src = dest_url.replace("&amp;", "&")
        ext = Path(urllib.parse.urlparse(src).path).suffix or ".jpg"
        dest = job.workdir / sanitize_filename(f"reddit_{post.get('id', 'post')}{ext}")
        await asyncio.to_thread(_download_sync, src, dest, cap)
        return True
    return False


async def _hls_to_mp4(job, playlist_url: str) -> None:
    dest = job.workdir / "threads_video.mp4"
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        args = [
            ffmpeg, "-y",
            "-headers", "Referer: https://www.threads.net/\r\n",
            "-i", playlist_url, "-c", "copy", str(dest),
        ]
        try:
            code, _log = await _spawn(job, args)
            if code == 0 and dest.exists() and dest.stat().st_size > 0 and sniff_kind(dest) is None:
                return
        except ApiError:
            pass
        dest.unlink(missing_ok=True)
    args = ytdlp_args(job.url, job.cookies_path)
    args = args[:-1] + ["--add-header", "Referer:https://www.threads.net/", args[-1]]
    try:
        await _run(job, args)
    except ApiError:
        raise ApiError("manifest_not_media", FINALIZE_ERRORS["manifest_not_media"], 422)
    if not media_files(job.workdir):
        raise ApiError("manifest_not_media", FINALIZE_ERRORS["manifest_not_media"], 422)


async def _threads(job) -> None:
    headers = {"User-Agent": "facebookexternalhit/1.1"}
    if job.cookie_header:
        headers["Cookie"] = job.cookie_header
    try:
        raw = await asyncio.to_thread(_fetch_sync, job.url, headers, 5 * 1024 * 1024)
    except Exception:
        raise ApiError("extractor_broken", "Threads is experimental and the post page could not be loaded.", 422)
    html = raw.decode("utf-8", "replace")
    cap = MAX_FILE_MB * 1024 * 1024

    def meta_content(prop: str) -> str | None:
        m = re.search(rf'property="{re.escape(prop)}"[^>]*content="([^"]+)"', html)
        if not m:
            m = re.search(rf'content="([^"]+)"[^>]*property="{re.escape(prop)}"', html)
        return m.group(1).replace("&amp;", "&") if m else None

    video = meta_content("og:video") or meta_content("og:video:url")
    if not video:
        m = re.search(r'"video_url":"(https:[^"]+)"', html)
        if m:
            video = m.group(1).replace("\\/", "/").replace("&amp;", "&")
    if video:
        if ".m3u8" in video.lower():
            await _hls_to_mp4(job, video)
            return
        ext = Path(urllib.parse.urlparse(video).path).suffix or ".mp4"
        dest = job.workdir / sanitize_filename(f"threads_video{ext}")
        try:
            await asyncio.to_thread(_download_sync, video, dest, cap)
        except ApiError as e:
            if e.code == "manifest_not_media":
                await _hls_to_mp4(job, video)
                return
            raise
        return
    image = meta_content("og:image")
    if image:
        ext = Path(urllib.parse.urlparse(image).path).suffix or ".jpg"
        dest = job.workdir / sanitize_filename(f"threads_image{ext}")
        await asyncio.to_thread(_download_sync, image, dest, cap)
        return
    if "login" in html.lower():
        raise ApiError("login_required", "This post needs a logged-in session. Paste cookies.txt from your browser.", 422)
    raise ApiError("extractor_broken", "Threads is experimental and this post's media could not be found (carousels are not supported yet).", 422)


async def run_engine(job) -> None:
    site, url = job.site, job.url
    cookies = job.cookies_path
    if site == "youtube":
        await _run(job, youtube_args(job.fmt, url, cookies))
    elif site == "reddit":
        if not await _reddit_direct(job):
            await _run(job, ytdlp_args(url, cookies))
    elif site == "facebook":
        videoish = any(k in url for k in ("/videos/", "/reel/", "watch"))
        yt = ytdlp_args(url, cookies)
        gd = gallery_args(site, url, cookies, job.workdir)
        await _first_success(job, [yt, gd] if videoish else [gd, yt], require_video=videoish)
    elif site == "instagram":
        reelish = any(k in url for k in ("/reel/", "/reels/", "/tv/"))
        await _first_success(
            job,
            [gallery_args(site, url, cookies, job.workdir), ytdlp_args(url, cookies)],
            require_video=reelish,
        )
    elif site == "twitter":
        await _first_success(job, [gallery_args(site, url, cookies, job.workdir), ytdlp_args(url, cookies)])
    elif site == "tiktok":
        await _first_success(job, [ytdlp_args(url, cookies), gallery_args(site, url, cookies, job.workdir)])
    elif site == "pixiv":
        await _run(job, gallery_args(site, url, cookies, job.workdir))
    elif site == "threads":
        await _threads(job)
    else:
        raise ApiError("unsupported_site", f"Unknown site: {site}", 400)
