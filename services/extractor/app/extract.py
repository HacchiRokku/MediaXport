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

from .config import JOB_TIMEOUT_SEC, MAX_FILE_MB
from .security import ApiError, map_error, sanitize_filename

_EXCLUDE = {"cookies.txt", "archive.zip", "probe.txt"}
_UA = "mediaxport-extractor/0.1 (local media downloader)"


def media_files(workdir: Path) -> list[Path]:
    if not workdir.exists():
        return []
    return sorted(
        p for p in workdir.iterdir() if p.is_file() and p.name not in _EXCLUDE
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
        "bv*[ext=mp4][height<=1080]+ba[ext=m4a]"
        "/b[ext=mp4][height<=1080]/bv*[height<=1080]+ba/b[height<=1080]"
    )
    return common + ["-f", fmt_select, "--merge-output-format", "mp4", url]


def ytdlp_args(url: str, cookies_path) -> list[str]:
    return [
        sys.executable, "-m", "yt_dlp", "--restrict-filenames",
        "-o", "%(title).150B [%(id)s].%(ext)s",
        *_js_runtime_args(), *_cookies_args(cookies_path), url,
    ]


def gallery_args(site: str, url: str, cookies_path, workdir: Path) -> list[str]:
    args = [sys.executable, "-m", "gallery_dl", "--dest", str(workdir)]
    if site == "pixiv":
        args += ["-o", "pixiv.ugoira=mp4"]
    args += _cookies_args(cookies_path)
    args.append(url)
    return args


async def _spawn(job, args: list[str]) -> tuple[int, str]:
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
        await asyncio.wait_for(asyncio.gather(reader, proc.wait()), timeout=JOB_TIMEOUT_SEC)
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


async def _first_success(job, argsets: list[list[str]]) -> None:
    last: ApiError | None = None
    for args in argsets:
        try:
            await _run(job, args)
        except ApiError as e:
            last = e
            continue
        if media_files(job.workdir):
            return
        last = ApiError("extractor_broken", "The extractor produced no files for this post.", 422)
    raise last or ApiError("extractor_broken", "Extraction failed.", 422)


def _fetch_sync(url: str, headers: dict, cap: int) -> bytes:
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read(cap + 1)


def _download_sync(url: str, dest: Path, cap_bytes: int) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": _UA})
    written = 0
    with urllib.request.urlopen(req, timeout=60) as resp, open(dest, "wb") as f:
        while True:
            chunk = resp.read(256 * 1024)
            if not chunk:
                break
            written += len(chunk)
            if written > cap_bytes:
                raise ApiError("file_too_large", "A file exceeded the size limit.", 422)
            f.write(chunk)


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
        ext = Path(urllib.parse.urlparse(video).path).suffix or ".mp4"
        dest = job.workdir / sanitize_filename(f"threads_video{ext}")
        await asyncio.to_thread(_download_sync, video, dest, cap)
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
        await _first_success(job, [yt, gd] if videoish else [gd, yt])
    elif site == "instagram":
        await _first_success(job, [gallery_args(site, url, cookies, job.workdir), ytdlp_args(url, cookies)])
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
