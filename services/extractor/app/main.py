import asyncio
import json
import shutil
from contextlib import asynccontextmanager
from importlib import metadata

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

from . import config
from .auth import auth_manager, browser_available, require_loopback
from .jobs import manager
from .security import ApiError, validate_url
from .sites import SITE_FORMATS, SITE_HOSTS


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await manager.start()
    yield
    await manager.stop()


app = FastAPI(title="mediaxport extractor", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type"],
)


@app.exception_handler(ApiError)
async def api_error_handler(_req: Request, exc: ApiError):
    return JSONResponse(status_code=exc.status, content={"code": exc.code, "message": exc.message})


def client_ip(headers, client_host: str | None) -> str:
    if config.TRUST_PROXY:
        cf = headers.get("cf-connecting-ip") if hasattr(headers, "get") else None
        if cf:
            return cf.split(",")[0].strip()
        xff = headers.get("x-forwarded-for") if hasattr(headers, "get") else None
        if xff:
            return xff.split(",")[0].strip()
    return client_host or "unknown"


def _client_ip(request: Request) -> str:
    return client_ip(request.headers, request.client.host if request.client else None)


@app.get("/health")
async def health():
    def ver(name: str) -> str | None:
        try:
            return metadata.version(name)
        except Exception:
            return None

    return {
        "ok": True,
        "disabled": config.DISABLE_EXTRACTOR,
        "versions": {
            "ytDlp": ver("yt-dlp"),
            "galleryDl": ver("gallery-dl"),
            "ffmpeg": shutil.which("ffmpeg") is not None,
            "ffprobe": shutil.which("ffprobe") is not None,
            "deno": shutil.which("deno") is not None,
        },
        "browserLogin": browser_available(),
        "activeJobs": sum(1 for j in manager.jobs.values() if j.status == "running"),
        "queuedJobs": sum(1 for j in manager.jobs.values() if j.status == "queued"),
    }


@app.post("/jobs", status_code=202)
async def create_job(request: Request):
    if config.DISABLE_EXTRACTOR:
        raise ApiError("disabled", "Downloads are temporarily unavailable.", 503)
    try:
        body = json.loads(await request.body() or b"{}")
    except Exception:
        raise ApiError("invalid_request", "Request body must be JSON.", 400)
    site = body.get("site")
    if not isinstance(site, str) or site not in SITE_HOSTS:
        raise ApiError("unsupported_site", "Unknown site.", 400)
    if site in config.DISABLED_SITES:
        raise ApiError("site_disabled", f"The {site} downloader is temporarily unavailable.", 503)
    fmt = body.get("format") or ("mp4" if site == "youtube" else "media")
    if fmt not in SITE_FORMATS[site]:
        raise ApiError("format_mismatch", f"{site} does not support format '{fmt}'.", 400)
    cookies = body.get("cookies") or ""
    if not isinstance(cookies, str):
        raise ApiError("cookies_invalid", "Cookies must be text (Netscape cookies.txt contents).", 400)
    auth_id = body.get("authSessionId") or None
    if auth_id and cookies.strip():
        raise ApiError("invalid_request", "Provide either cookies or authSessionId, not both.", 400)
    if auth_id:
        cookies = auth_manager.cookies_text_for(str(auth_id), site)
    url = validate_url(site, str(body.get("url") or ""))
    job = manager.create(site, fmt, url, cookies, _client_ip(request))
    return {"jobId": job.id, "status": job.status}


@app.get("/jobs/{job_id}")
async def get_job(job_id: str):
    job = manager.get(job_id)
    if not job:
        raise ApiError("not_found", "Job not found (it may have expired).", 404)
    return {
        "status": job.status,
        "progress": job.progress,
        "error": job.error,
        "files": job.files,
    }


@app.get("/jobs/{job_id}/files/{name}")
async def get_file(job_id: str, name: str):
    job = manager.get(job_id)
    if not job or job.status != "done":
        raise ApiError("not_found", "File not found (job may still be running or expired).", 404)
    match = next((f for f in job.files if f["name"] == name), None)
    if not match:
        raise ApiError("not_found", "File not found in this job.", 404)
    path = job.workdir / match["name"]
    return FileResponse(path, media_type=match["mime"], filename=match["name"])


@app.get("/jobs/{job_id}/archive")
async def get_archive(job_id: str):
    job = manager.get(job_id)
    if not job or job.status != "done" or len(job.files) <= 1:
        raise ApiError("not_found", "No archive for this job.", 404)
    archive = await asyncio.to_thread(manager.build_archive, job)
    return FileResponse(archive, media_type="application/zip", filename="download.zip")


def _guard_loopback(request: Request) -> None:
    require_loopback(request.headers, request.client.host if request.client else None)


@app.post("/auth/browser", status_code=201)
async def start_browser_login(request: Request):
    _guard_loopback(request)
    try:
        body = json.loads(await request.body() or b"{}")
    except Exception:
        raise ApiError("invalid_request", "Request body must be JSON.", 400)
    site = body.get("site")
    if not isinstance(site, str) or site not in SITE_HOSTS:
        raise ApiError("unsupported_site", "Unknown site.", 400)
    return await auth_manager.start(site)


@app.get("/auth/{auth_id}/status")
async def browser_login_status(request: Request, auth_id: str):
    _guard_loopback(request)
    return auth_manager.status(auth_id)


@app.delete("/auth/{auth_id}", status_code=204)
async def browser_login_delete(request: Request, auth_id: str):
    _guard_loopback(request)
    await auth_manager.close(auth_id)
    return Response(status_code=204)


@app.delete("/jobs/{job_id}", status_code=204)
async def delete_job(job_id: str):
    await manager.delete(job_id)
    return Response(status_code=204)
