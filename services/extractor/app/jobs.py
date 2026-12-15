import asyncio
import shutil
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

from . import config, extract
from .security import ApiError, cookie_header, parse_cookies

MIME_BY_EXT = {
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".opus": "audio/opus",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
    ".mkv": "video/x-matroska",
}


def kind_for(name: str) -> str:
    mime = MIME_BY_EXT.get(Path(name).suffix.lower(), "")
    if mime.startswith("video/"):
        return "video"
    if mime.startswith("audio/"):
        return "audio"
    if mime.startswith("image/"):
        return "image"
    return "file"


@dataclass
class Job:
    id: str
    site: str
    fmt: str
    url: str
    workdir: Path
    cookies_path: Path | None = None
    cookie_header: str = ""
    status: str = "queued"
    progress: float | None = None
    files: list[dict] = field(default_factory=list)
    error: dict | None = None
    task: asyncio.Task | None = None
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None


class JobManager:
    def __init__(self) -> None:
        self.jobs: dict[str, Job] = {}
        self.sem = asyncio.Semaphore(config.MAX_CONCURRENT)
        self._hits: dict[str, list[float]] = {}
        self._global: list[float] = []
        self._sweeper: asyncio.Task | None = None

    async def start(self) -> None:
        config.WORK_DIR.mkdir(parents=True, exist_ok=True)
        config.COOKIE_DIR.mkdir(parents=True, exist_ok=True)
        for child in list(config.WORK_DIR.iterdir()):
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
        if config.COOKIE_DIR.exists():
            for child in list(config.COOKIE_DIR.iterdir()):
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
        self._sweeper = asyncio.create_task(self._sweep_loop())

    async def stop(self) -> None:
        if self._sweeper:
            self._sweeper.cancel()
        for job in list(self.jobs.values()):
            if job.task and not job.task.done():
                job.task.cancel()
        self.jobs.clear()

    def _rate_check(self, ip: str) -> None:
        now = time.time()
        self._global = [t for t in self._global if t > now - 86400]
        if len(self._global) >= config.GLOBAL_PER_DAY:
            raise ApiError("rate_limited", "Daily download limit reached. Try again tomorrow.", 429)
        hits = [t for t in self._hits.get(ip, []) if t > now - 86400]
        if (
            sum(1 for t in hits if t > now - 600) >= config.RATE_PER_10MIN
            or sum(1 for t in hits if t > now - 3600) >= config.RATE_PER_HOUR
            or len(hits) >= config.RATE_PER_DAY
        ):
            raise ApiError("rate_limited", "Too many requests — wait a minute and retry.", 429)
        hits.append(now)
        self._hits[ip] = hits
        self._global.append(now)

    def create(self, site: str, fmt: str, url: str, cookies_text: str, ip: str) -> Job:
        active = sum(1 for j in self.jobs.values() if j.status in ("queued", "running"))
        if active >= config.QUEUE_CAP:
            raise ApiError("rate_limited", "Server is busy right now. Try again in a moment.", 429)
        self._rate_check(ip)
        normalized, rows = parse_cookies(cookies_text, site) if cookies_text else ("", [])

        job_id = uuid.uuid4().hex[:16]
        while job_id in self.jobs:
            job_id = uuid.uuid4().hex[:16]
        workdir = config.WORK_DIR / job_id
        workdir.mkdir(parents=True, exist_ok=True)
        try:
            workdir.chmod(0o700)
        except OSError:
            pass

        cookies_path: Path | None = None
        header = ""
        if normalized:
            cdir = config.COOKIE_DIR / job_id
            cdir.mkdir(parents=True, exist_ok=True)
            try:
                cdir.chmod(0o700)
            except OSError:
                pass
            cookies_path = cdir / "cookies.txt"
            cookies_path.write_text(normalized, encoding="utf-8")
            try:
                cookies_path.chmod(0o600)
            except OSError:
                pass
            header = cookie_header(rows)

        job = Job(
            id=job_id, site=site, fmt=fmt, url=url, workdir=workdir,
            cookies_path=cookies_path, cookie_header=header,
        )
        self.jobs[job_id] = job
        job.task = asyncio.create_task(self._run(job))
        return job

    def _validated_files(self, validated) -> list[dict]:
        files = []
        for p, cls in validated:
            if cls:
                if cls["has_video"]:
                    kind = "video"
                elif cls["has_audio"]:
                    kind = "audio"
                elif cls["is_image"]:
                    kind = "image"
                else:
                    kind = kind_for(p.name)
            else:
                kind = kind_for(p.name)
            files.append({
                "name": p.name,
                "size": p.stat().st_size,
                "kind": kind,
                "mime": MIME_BY_EXT.get(p.suffix.lower(), "application/octet-stream"),
            })
        return files

    def _delete_cookies(self, job: Job) -> None:
        if job.cookies_path:
            try:
                job.cookies_path.unlink(missing_ok=True)
            except OSError:
                pass
            shutil.rmtree(job.cookies_path.parent, ignore_errors=True)
            job.cookies_path = None
            job.cookie_header = ""

    async def _run(self, job: Job) -> None:
        try:
            async with self.sem:
                job.status = "running"
                try:
                    await extract.run_engine(job)
                    validated = await extract.finalize(job)
                    files = self._validated_files(validated)
                    if len(files) > config.MAX_FILES:
                        raise ApiError("too_many_files", "This post has too many media items.", 422)
                    max_file = config.MAX_FILE_MB * 1024 * 1024
                    max_job = config.MAX_JOB_MB * 1024 * 1024
                    if any(f["size"] > max_file for f in files):
                        raise ApiError("file_too_large", "A file exceeded the 500 MB limit.", 422)
                    if sum(f["size"] for f in files) > max_job:
                        raise ApiError("job_too_large", "This download exceeded the 1 GB job limit.", 422)
                    job.files = files
                    job.progress = 100
                    job.status = "done"
                except ApiError as e:
                    job.status = "error"
                    job.error = {"code": e.code, "message": e.message}
                except asyncio.CancelledError:
                    job.status = "error"
                    job.error = {"code": "cancelled", "message": "Download cancelled."}
                    raise
                except Exception as e:  # never leak str(e): may contain URLs/tokens
                    print(f"job {job.id} internal error: {type(e).__name__}", flush=True)
                    job.status = "error"
                    job.error = {"code": "internal", "message": "Server error. Try again."}
                finally:
                    self._delete_cookies(job)
                    job.finished_at = time.time()
        except asyncio.CancelledError:
            self._delete_cookies(job)
            job.finished_at = time.time()

    def get(self, job_id: str) -> Job | None:
        return self.jobs.get(job_id)

    async def delete(self, job_id: str) -> None:
        job = self.jobs.pop(job_id, None)
        if not job:
            return
        if job.task and not job.task.done():
            job.task.cancel()
            try:
                await job.task
            except BaseException:
                pass
        self._delete_cookies(job)
        shutil.rmtree(job.workdir, ignore_errors=True)

    def build_archive(self, job: Job) -> Path:
        archive = job.workdir / "archive.zip"
        if archive.exists():
            return archive
        # Build under a unique temp name, then atomically replace: two
        # simultaneous archive requests must not interleave writes.
        tmp = job.workdir / f"archive.{uuid.uuid4().hex}.tmp"
        try:
            with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_STORED) as zf:
                for f in job.files:
                    zf.write(job.workdir / f["name"], arcname=f["name"])
            tmp.replace(archive)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        return archive

    async def _sweep_loop(self) -> None:
        while True:
            await asyncio.sleep(300)
            now = time.time()
            for job in list(self.jobs.values()):
                if job.finished_at and now - job.finished_at > config.JOB_TTL_SEC:
                    await self.delete(job.id)


manager = JobManager()
