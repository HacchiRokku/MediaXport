import ipaddress
import re
from urllib.parse import urlparse

from .sites import COOKIE_DOMAINS, SITE_HOSTS

MAX_COOKIE_BYTES = 256 * 1024
MAX_COOKIES = 500


class ApiError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def validate_url(site: str, raw: str) -> str:
    if site not in SITE_HOSTS:
        raise ApiError("unsupported_site", f"Unknown site: {site}")
    text = (raw or "").strip()
    if not text:
        raise ApiError("invalid_url", "A URL is required")
    if "://" not in text:
        text = "https://" + text
    try:
        url = urlparse(text)
        port = url.port  # raises ValueError on malformed ports
    except ValueError:
        raise ApiError("invalid_url", "That URL could not be parsed")
    if url.scheme not in ("http", "https"):
        raise ApiError("invalid_url", "Only http/https links are supported")
    if url.username or url.password:
        raise ApiError("invalid_url", "Links with embedded credentials are not allowed")
    if port not in (None, 80, 443):
        raise ApiError("invalid_url", "Links with custom ports are not allowed")
    host = (url.hostname or "").lower()
    if not host:
        raise ApiError("invalid_url", "That URL has no host")
    try:
        ipaddress.ip_address(host)
        raise ApiError("invalid_url", "IP-address links are not allowed")
    except ValueError:
        pass
    for allowed in SITE_HOSTS[site]:
        if host == allowed or host.endswith("." + allowed):
            return url.geturl()
    raise ApiError("host_mismatch", f"This tool only accepts {site} links (got {host})")


def parse_cookies(text: str, site: str) -> tuple[str, list[list[str]]]:
    """Validate Netscape cookies.txt content. Returns (normalized_text, rows)."""
    if not text or not text.strip():
        return "", []
    if len(text.encode("utf-8", "replace")) > MAX_COOKIE_BYTES:
        raise ApiError("cookies_invalid", "Cookie file is too large")
    rows: list[list[str]] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#HttpOnly_"):
            stripped = stripped[len("#HttpOnly_"):]
        elif stripped.startswith("#"):
            continue
        parts = stripped.split("\t")
        if len(parts) < 7:
            continue
        rows.append(parts[:7])
    if not rows:
        raise ApiError(
            "cookies_invalid",
            "No valid Netscape cookie lines found. Export cookies.txt from your browser and paste its contents.",
        )
    if len(rows) > MAX_COOKIES:
        raise ApiError("cookies_invalid", "Too many cookies in the pasted file")
    domains = {r[0].lstrip(".").lower() for r in rows}
    expected = COOKIE_DOMAINS.get(site, [])
    if not any(d == e or d.endswith("." + e) for d in domains for e in expected):
        raise ApiError(
            "cookies_invalid",
            "None of the pasted cookies appear to belong to this site. Export cookies from the site's domain.",
        )
    return "\n".join("\t".join(r) for r in rows) + "\n", rows


def cookie_header(rows: list[list[str]]) -> str:
    pairs = [f"{r[5]}={r[6]}" for r in rows if len(r) >= 7 and r[5]]
    return "; ".join(pairs)


_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')


def sanitize_filename(name: str) -> str:
    base = name.replace("\\", "/").split("/")[-1]
    clean = _UNSAFE.sub("_", base).strip().strip(".")
    return clean or "download"


def map_error(stderr: str, cookies_used: bool = False) -> tuple[str, str]:
    """Map raw extractor stderr to a safe (code, message). Never leaks logs."""
    s = (stderr or "").lower()
    if "age" in s and ("restrict" in s or "sign in" in s or "confirm" in s):
        return "age_restricted", "Age-restricted — cookies from an account allowed to view it are required."
    if "checkpoint" in s or "suspicious" in s or "we detected" in s:
        if cookies_used:
            return "cookies_invalid", "Cookies expired, invalid, or flagged by the site. Re-export them and try again."
        return "login_required", "This post needs a logged-in session. Log in with browser and try again."
    if any(p in s for p in ("registered users who follow", "only available for registered users", "use --cookies", "unauthorized", "http error 401", "http error 403", "authentication")):
        if cookies_used:
            return "cookies_invalid", "Cookies expired, invalid, or flagged by the site. Re-export them and try again."
        return "login_required", "This post needs a logged-in session. Log in with browser and try again."
    if any(p in s for p in ("sign in to confirm", "you must be logged in", "login required", "please log in", "cookies are required", "authentication required", "log in to")):
        if "not a bot" in s and cookies_used:
            return "extractor_broken", "The site is bot-checking this server right now. Try again later, or use a different link."
        return "login_required", "This post needs a logged-in session. Log in with browser and try again."
    if any(p in s for p in ("captcha", "verify you are human", "unusual traffic", "are you a robot")):
        return "extractor_broken", "The site is bot-checking this server right now. Try again later."
    if any(p in s for p in ("too many requests", "rate limit", "429")):
        return "rate_limited", "The source site is rate-limiting requests. Wait a minute and retry."
    if any(p in s for p in ("private", "privacy has been changed", "content may have been deleted", "deleted", "has been removed", "video unavailable", "account suspended", "does not exist", "not available in your country", "geo", "404", "not found")):
        return "private_or_unavailable", "This post is private, deleted, or unavailable in this region."
    if any(p in s for p in ("unsupported url", "no video formats found", "no audio formats", "could not find extractor", "no media", "no formats")):
        return "extractor_broken", "The extractor couldn't find downloadable media in this post. It may have changed; try again later."
    return "extractor_broken", "Extraction failed. The site may have changed its pages; try again later."
