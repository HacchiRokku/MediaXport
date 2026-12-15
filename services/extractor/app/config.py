import os
from pathlib import Path


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, "") or default)
    except ValueError:
        return default


DISABLE_EXTRACTOR = os.getenv("DISABLE_EXTRACTOR") == "1"
DISABLED_SITES = {
    s.strip() for s in os.getenv("DISABLED_SITES", "").split(",") if s.strip()
}
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173",
    ).split(",")
    if o.strip()
]

WORK_DIR = Path(os.getenv("WORK_DIR", "work"))
COOKIE_DIR = Path(os.getenv("COOKIE_DIR", str(WORK_DIR / "_cookies")))

MAX_FILE_MB = _int("MAX_FILE_MB", 500)
MAX_JOB_MB = _int("MAX_JOB_MB", 1024)
MAX_FILES = _int("MAX_FILES", 100)
JOB_TIMEOUT_SEC = _int("JOB_TIMEOUT_SEC", 600)
MAX_CONCURRENT = _int("MAX_CONCURRENT", 3)

# Only honor CF-Connecting-IP / X-Forwarded-For when the service sits behind
# a trusted proxy (Cloudflare Tunnel). Direct exposure must not trust them:
# any client could spoof XFF to dodge per-IP rate limits.
TRUST_PROXY = os.getenv("TRUST_PROXY") == "1"

TRANSCODE_MAX_MB = _int("TRANSCODE_MAX_MB", 250)
TRANSCODE_TIMEOUT_SEC = _int("TRANSCODE_TIMEOUT_SEC", 180)

JOB_TTL_SEC = 30 * 60
QUEUE_CAP = 20
RATE_PER_10MIN = 6
RATE_PER_HOUR = 30
RATE_PER_DAY = 50
GLOBAL_PER_DAY = 300
