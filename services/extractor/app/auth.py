import asyncio
import json
import os
import secrets
import shutil
import signal
import subprocess
import tempfile
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

import websockets

from .config import AUTH_BROWSER_LOCAL_ONLY
from .security import ApiError
from .sites import COOKIE_DOMAINS

LOGIN_URLS = {
    "youtube": "https://www.youtube.com/signin",
    "facebook": "https://www.facebook.com/login",
    "instagram": "https://www.instagram.com/accounts/login/",
    "twitter": "https://x.com/i/flow/login",
    "reddit": "https://www.reddit.com/login",
    "threads": "https://www.threads.net/login",
    "tiktok": "https://www.tiktok.com/login",
    "pixiv": "https://accounts.pixiv.net/login?return_to=https%3A%2F%2Fwww.pixiv.net%2F",
}

# Authorized when ANY group is fully present.
REQUIRED_COOKIES: dict[str, list[list[str]]] = {
    "youtube": [["SID"], ["__Secure-3PSID"]],
    "facebook": [["c_user", "xs"]],
    "instagram": [["sessionid"]],
    "twitter": [["auth_token", "ct0"]],
    "reddit": [["reddit_session"]],
    "threads": [["sessionid"]],
    "tiktok": [["sessionid"]],
    "pixiv": [["PHPSESSID"]],
}

CHROME_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "chrome",
]

LOGIN_TIMEOUT_SEC = 300
AUTH_TTL_SEC = 30 * 60


def find_chrome() -> str | None:
    env = os.getenv("CHROME_PATH")
    if env and Path(env).exists():
        return env
    for cand in CHROME_CANDIDATES:
        if "/" in cand:
            if Path(cand).exists():
                return cand
        else:
            found = shutil.which(cand)
            if found:
                return found
    return None


def browser_available() -> bool:
    if Path("/.dockerenv").exists():
        return False
    return find_chrome() is not None


def require_loopback(headers, client_host: str | None) -> None:
    if not AUTH_BROWSER_LOCAL_ONLY:
        return
    forwarded = any(
        (headers.get(h) if hasattr(headers, "get") else None)
        for h in ("x-forwarded-for", "cf-connecting-ip")
    )
    if forwarded or client_host not in ("127.0.0.1", "::1", "localhost"):
        raise ApiError(
            "browser_login_unavailable",
            "Browser login is local-only. Open the site from localhost with the extractor on your own machine.",
            403,
        )


def _domain_matches(cookie_domain: str, site: str) -> bool:
    d = cookie_domain.lower().lstrip(".")
    return any(d == e or d.endswith("." + e) for e in COOKIE_DOMAINS.get(site, []))


def cookies_to_netscape(cookies: list[dict], site: str) -> str:
    rows = []
    for c in cookies:
        domain = c.get("domain") or ""
        if not _domain_matches(domain, site):
            continue
        rows.append("\t".join([
            domain,
            "TRUE" if domain.startswith(".") else "FALSE",
            c.get("path") or "/",
            "TRUE" if c.get("secure") else "FALSE",
            str(int(c.get("expires") or 0)) if (c.get("expires") or 0) > 0 else "0",
            c.get("name") or "",
            c.get("value") or "",
        ]))
    return "\n".join(rows) + ("\n" if rows else "")


def has_required(cookies: list[dict], site: str) -> bool:
    names = {c.get("name") for c in cookies}
    return any(all(n in names for n in group) for group in REQUIRED_COOKIES.get(site, []))


@dataclass
class AuthSession:
    id: str
    site: str
    profile_dir: Path
    proc: subprocess.Popen | None = None
    status: str = "pending"
    cookies_text: str = ""
    expires_at: float = 0.0
    task: asyncio.Task | None = None


class AuthManager:
    def __init__(self) -> None:
        self.sessions: dict[str, AuthSession] = {}

    async def start(self, site: str) -> dict:
        if site not in LOGIN_URLS:
            raise ApiError("unsupported_site", f"Unknown site: {site}", 400)
        if not browser_available():
            raise ApiError(
                "browser_login_unavailable",
                "Browser login needs the extractor running natively on your computer with Chrome/Brave installed (not in Docker).",
                503,
            )
        chrome = find_chrome()
        profile = Path(tempfile.mkdtemp(prefix="mediaxport-login-"))
        try:
            profile.chmod(0o700)
        except OSError:
            pass
        args = [
            chrome,  # type: ignore[arg-type]
            f"--user-data-dir={profile}",
            "--remote-debugging-port=0",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-sync",
            "--disable-extensions",
        ]
        if os.getenv("CHROME_HEADLESS") == "1":
            args.append("--headless=new")
        args.append(LOGIN_URLS[site])
        proc = subprocess.Popen(
            args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        session = AuthSession(
            id=secrets.token_urlsafe(24),
            site=site,
            profile_dir=profile,
            proc=proc,
            expires_at=time.time() + LOGIN_TIMEOUT_SEC,
        )
        self.sessions[session.id] = session
        session.task = asyncio.create_task(self._poll(session))
        return {
            "authSessionId": session.id,
            "loginUrl": LOGIN_URLS[site],
            "expiresAt": session.expires_at,
        }

    def status(self, auth_id: str) -> dict:
        s = self.sessions.get(auth_id)
        if not s:
            raise ApiError("auth_session_expired", "Your browser login expired. Log in again.", 404)
        if s.status == "authorized" and time.time() > s.expires_at:
            s.status = "expired"
            s.cookies_text = ""
        return {"site": s.site, "status": s.status}

    def cookies_text_for(self, auth_id: str, site: str) -> str:
        s = self.sessions.get(auth_id)
        if (
            not s
            or s.site != site
            or s.status != "authorized"
            or time.time() > s.expires_at
            or not s.cookies_text
        ):
            raise ApiError("auth_session_expired", "Your browser login expired. Log in again.", 422)
        return s.cookies_text

    async def close(self, auth_id: str) -> None:
        s = self.sessions.pop(auth_id, None)
        if not s:
            return
        if s.task and not s.task.done():
            s.task.cancel()
            try:
                await s.task
            except BaseException:
                pass
        self._cleanup_browser(s)
        s.cookies_text = ""

    def _cleanup_browser(self, s: AuthSession) -> None:
        proc = s.proc
        if proc and proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except Exception:
                proc.terminate()
            for _ in range(50):
                if proc.poll() is not None:
                    break
                time.sleep(0.1)
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except Exception:
                    proc.kill()
        shutil.rmtree(s.profile_dir, ignore_errors=True)

    async def _poll(self, s: AuthSession) -> None:
        deadline = time.time() + LOGIN_TIMEOUT_SEC
        port: int | None = None
        try:
            while s.status == "pending":
                if s.proc and s.proc.poll() is not None:
                    s.status = "closed"
                    break
                if time.time() > deadline:
                    s.status = "expired"
                    break
                if port is None:
                    port = self._read_port(s.profile_dir)
                if port:
                    try:
                        cookies = await self._harvest(port)
                    except Exception:
                        cookies = []
                    if cookies and has_required(cookies, s.site):
                        text = cookies_to_netscape(cookies, s.site)
                        if text:
                            s.cookies_text = text
                            s.status = "authorized"
                            s.expires_at = time.time() + AUTH_TTL_SEC
                            self._cleanup_browser(s)
                            asyncio.create_task(self._expire(s))
                            return
                await asyncio.sleep(2)
        except asyncio.CancelledError:
            raise
        finally:
            if s.status in ("closed", "expired"):
                self._cleanup_browser(s)

    async def _expire(self, s: AuthSession) -> None:
        delay = max(0.0, s.expires_at - time.time())
        await asyncio.sleep(delay)
        if self.sessions.get(s.id) is s and s.status == "authorized":
            s.status = "expired"
            s.cookies_text = ""

    @staticmethod
    def _read_port(profile: Path) -> int | None:
        try:
            lines = (profile / "DevToolsActivePort").read_text().splitlines()
            return int(lines[0]) if lines else None
        except Exception:
            return None

    async def _harvest(self, port: int) -> list[dict]:
        version_raw = await asyncio.to_thread(
            lambda: urllib.request.urlopen(
                f"http://127.0.0.1:{port}/json/version", timeout=5
            ).read()
        )
        ws_url = json.loads(version_raw.decode("utf-8", "replace"))["webSocketDebuggerUrl"]
        cookies: list[dict] = []
        async with websockets.connect(ws_url, max_size=10 * 1024 * 1024) as ws:
            await ws.send(json.dumps({"id": 1, "method": "Storage.enable"}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                if msg.get("id") == 1:
                    break
            await ws.send(json.dumps({"id": 2, "method": "Storage.getCookies"}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=5))
                if msg.get("id") == 2:
                    cookies = (msg.get("result") or {}).get("cookies") or []
                    break
        return cookies


auth_manager = AuthManager()
