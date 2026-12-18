"""The site password: every page and API is locked behind SITE_PASSWORD.

Only /health and the login page are open. A correct password sets a signed,
HttpOnly cookie good for 30 days; changing SITE_PASSWORD signs everyone out.
Five wrong tries from one address lock it out for fifteen minutes. With no
SITE_PASSWORD set the site stays locked (it fails closed).
"""

import hashlib
import hmac
import os
import time
from html import escape

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

COOKIE = "ta_session"
MAX_AGE = 30 * 24 * 3600
TRIES, LOCK_SECONDS = 5, 15 * 60
GLOBAL_TRIES = 20          # wrong tries from all addresses together before everyone waits
OPEN = ("/health", "/login")
_fails: dict[str, list[float]] = {}


def _password() -> str:
    return (os.getenv("SITE_PASSWORD") or "").strip()


def _key() -> bytes:
    return hashlib.sha256(b"ta-site:" + _password().encode()).digest()


def make_token(now: float | None = None) -> str:
    exp = str(int((now or time.time()) + MAX_AGE))
    return exp + "." + hmac.new(_key(), exp.encode(), hashlib.sha256).hexdigest()


def valid(token: str | None, now: float | None = None) -> bool:
    if not token or not _password() or "." not in token:
        return False
    exp, sig = token.split(".", 1)
    good = hmac.new(_key(), exp.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig.encode("utf-8", "replace"), good.encode()) and exp.isdigit() and int(exp) > (now or time.time())


def _client(request: Request) -> str:
    # The proxy appends the real address last; anything before it the client can forge.
    fwd = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",") if p.strip()]
    return fwd[-1] if fwd else (request.client.host if request.client else "?")


def _locked(ip: str, now: float) -> int:
    """Seconds left on this address's lock (or the global one), 0 if none."""
    for key in list(_fails):                      # forget old failures, so the table can't grow
        _fails[key] = [t for t in _fails[key] if now - t < LOCK_SECONDS]
        if not _fails[key]:
            del _fails[key]
    everyone = sorted(t for ts in _fails.values() for t in ts)
    if len(everyone) >= GLOBAL_TRIES:
        return int(LOCK_SECONDS - (now - everyone[-GLOBAL_TRIES]))
    recent = _fails.get(ip, [])
    return int(LOCK_SECONDS - (now - recent[0])) if len(recent) >= TRIES else 0


def page(message: str = "") -> HTMLResponse:
    note = f'<p class="err">{escape(message)}</p>' if message else ""
    return HTMLResponse(f"""<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Sign in</title><style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#161719;color:#e6e7e9;
font:14px -apple-system,Segoe UI,Roboto,sans-serif}}
form{{width:280px;padding:24px;background:#1d1e21;border:1px solid #2e3035;border-radius:6px}}
h1{{font-size:15px;margin:0 0 16px}} input,button{{width:100%;box-sizing:border-box;height:34px;border-radius:4px;font:inherit}}
input{{background:#161719;color:inherit;border:1px solid #3b3e44;padding:0 10px;margin-bottom:10px}}
button{{background:#2f6feb;color:#fff;border:0;cursor:pointer}} .err{{color:#f0716b;margin:0 0 10px}}
</style></head><body><form method="post" action="/login">
<h1>TradingAgents</h1>{note}<input type="password" name="password" placeholder="Password" autofocus required>
<button type="submit">Sign in</button></form></body></html>""", status_code=401 if message else 200)


async def login(request: Request):
    now, ip = time.time(), _client(request)
    if not _password():
        return page("No SITE_PASSWORD is set on the server.")
    wait = _locked(ip, now)
    if wait:
        return page(f"Too many wrong tries. Try again in {wait // 60 + 1} min.")
    form = (await request.body()).decode("utf-8", "replace")
    from urllib.parse import parse_qs

    supplied = (parse_qs(form).get("password") or [""])[0].strip()
    if not hmac.compare_digest(supplied.encode(), _password().encode()):
        _fails.setdefault(ip, []).append(now)
        left = min(TRIES - len(_fails[ip]), GLOBAL_TRIES - sum(len(v) for v in _fails.values()))
        return page(f"Wrong password. {left} tr{'y' if left == 1 else 'ies'} left." if left > 0
                    else "Too many wrong tries. Locked for 15 min.")
    _fails.pop(ip, None)
    resp = RedirectResponse("/", status_code=303)
    resp.set_cookie(COOKIE, make_token(now), max_age=MAX_AGE, httponly=True, secure=True, samesite="lax")
    return resp


def logout():
    resp = RedirectResponse("/login", status_code=303)
    resp.delete_cookie(COOKIE)
    return resp


def unlocked() -> bool:
    """SITE_LOCK=off opens every page and read; runs, cancels, wipe and archive keep the PIN."""
    return (os.getenv("SITE_LOCK") or "").strip().lower() in ("off", "0", "no", "false")


async def guard(request: Request, call_next):
    """Middleware: let signed-in browsers and the open paths through."""
    path = request.url.path
    if unlocked() or path in OPEN or valid(request.cookies.get(COOKIE)):
        return await call_next(request)
    if path.startswith("/api/"):
        return JSONResponse({"detail": "Sign in first."}, status_code=401)
    return RedirectResponse("/login", status_code=303)
