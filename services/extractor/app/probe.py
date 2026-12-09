import asyncio
import json
import os
import shutil
import signal
from pathlib import Path

IMAGE_CODECS = {"mjpeg", "png", "gif", "webp", "bmp", "tiff"}
IMAGE_FORMATS = {"image2", "jpeg_pipe", "png_pipe", "webp_pipe", "gif", "webp", "bmp_pipe"}
JUNK_SUFFIXES = {".part", ".ytdl", ".temp", ".tmp", ".json", ".vtt", ".srt", ".description"}


def sniff_bytes(data: bytes) -> str | None:
    if not data:
        return "empty"
    if data.startswith(b"#EXTM3U"):
        return "manifest"
    head = data.lstrip().lower()
    if head.startswith(b"<!doctype") or head.startswith(b"<html") or head.startswith(b"{"):
        return "html"
    return None


def sniff_kind(path: Path) -> str | None:
    try:
        with open(path, "rb") as f:
            return sniff_bytes(f.read(512))
    except OSError:
        return "empty"


async def probe(path: Path, timeout: float = 10) -> dict | None:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    proc = await asyncio.create_subprocess_exec(
        ffprobe, "-v", "error", "-print_format", "json",
        "-show_streams", "-show_format", str(path),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except BaseException:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            pass
        try:
            await proc.wait()
        except Exception:
            pass
        return None
    if proc.returncode != 0:
        return None
    try:
        return json.loads(out.decode("utf-8", "replace"))
    except Exception:
        return None


def classify(info: dict | None) -> dict:
    empty = {
        "has_video": False, "has_audio": False, "is_image": False,
        "vcodec": None, "acodec": None, "format_name": "",
    }
    if not info:
        return empty
    streams = info.get("streams") or []
    vids = [
        s for s in streams
        if s.get("codec_type") == "video"
        and not (s.get("disposition") or {}).get("attached_pic")
    ]
    auds = [s for s in streams if s.get("codec_type") == "audio"]
    fmt = (info.get("format") or {}).get("format_name", "") or ""
    fmtset = set(fmt.split(","))
    is_image = (
        len(vids) == 1
        and not auds
        and vids[0].get("codec_name") in IMAGE_CODECS
        and bool(fmtset & IMAGE_FORMATS)
    )
    return {
        "has_video": bool(vids) and not is_image,
        "has_audio": bool(auds),
        "is_image": is_image,
        "vcodec": vids[0].get("codec_name") if vids else None,
        "acodec": auds[0].get("codec_name") if auds else None,
        "format_name": fmt,
    }
