import asyncio
import hashlib
import hmac
import logging
import os
import re
import secrets
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from uuid import uuid4

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .demo import init_demo, monitor_demo, router as demo_router
from .diagnosis import fallback, gemini_summary
from .probes import monitor_url, probe
from .store import Store, now_ms

SESSION_SECONDS = 7 * 24 * 60 * 60
SECURE_COOKIES = os.getenv("GHOSTGRID_SECURE_COOKIES") == "1"
DB_PATH = os.getenv("GHOSTGRID_DB", str(Path(__file__).resolve().parents[1] / "ghostgrid.sqlite"))
DEMO_ENABLED = os.getenv("GHOSTGRID_DEMO", "1") != "0"
logger = logging.getLogger(__name__)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64).hex()


async def schedule(store):
    async def check(monitor):
        result = await asyncio.to_thread(probe, monitor["url"])
        store.record_check(monitor["id"], result)

    while True:
        try:
            with store.connect() as db:
                due = db.execute("SELECT id, url FROM monitors WHERE next_check <= ? ORDER BY next_check LIMIT 8",
                                 (now_ms(),)).fetchall()
            await asyncio.gather(*(check(monitor) for monitor in due))
        except Exception:
            logger.exception("Monitor cycle failed")
        await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(app):
    app.state.store = Store(DB_PATH)
    app.state.attempts = {}
    app.state.diagnosis_lock = asyncio.Lock()
    app.state.next_diagnosis = 0
    workers = [asyncio.create_task(schedule(app.state.store))]
    if DEMO_ENABLED:
        init_demo(app)
        workers.append(asyncio.create_task(monitor_demo(app)))
    try:
        yield
    finally:
        for worker in workers:
            worker.cancel()
        for worker in workers:
            with suppress(asyncio.CancelledError):
                await worker


app = FastAPI(title="GhostGrid", lifespan=lifespan)
if DEMO_ENABLED:
    app.include_router(demo_router)


class Credentials(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(min_length=12, max_length=128)


class MonitorInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    url: str = Field(min_length=1, max_length=1024)


def require_write_header(request: Request):
    if request.headers.get("x-ghostgrid-app") != "1":
        raise HTTPException(403, "Invalid request origin.")


def account(request: Request):
    token = request.cookies.get("gg_session", "")
    if re.fullmatch(r"[a-f0-9]{64}", token):
        with request.app.state.store.connect() as db:
            user = db.execute("""SELECT a.id, a.email FROM sessions s JOIN accounts a ON a.id = s.account_id
                                 WHERE s.token = ? AND s.expires_at > ?""", (digest(token), now_ms())).fetchone()
            if user is not None:
                return user
    raise HTTPException(401, "Sign in to continue.")


async def authenticate(request, response, credentials, signup):
    email = credentials.email.strip().lower()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise HTTPException(400, "Enter a valid email address.")

    now = now_ms()
    attempts = request.app.state.attempts
    for key, (until, _) in list(attempts.items()):
        if until <= now:
            del attempts[key]
    ip = request.client.host if request.client else "unknown"
    until, count = attempts.get(ip, (now + 60_000, 0))
    if count >= 15:
        raise HTTPException(429, "Try again in a minute.")
    attempts[ip] = (until, count + 1)

    store = request.app.state.store
    if signup:
        user_id = str(uuid4())
        salt = secrets.token_hex(16)
        hashed = await asyncio.to_thread(password_hash, credentials.password, salt)
        with store.connect() as db:
            inserted = db.execute("INSERT OR IGNORE INTO accounts VALUES (?, ?, ?)",
                                  (user_id, email, f"{salt}:{hashed}"))
            if not inserted.rowcount:
                raise HTTPException(409, "An account already uses this email.")
    else:
        with store.connect() as db:
            user = db.execute("SELECT id, password FROM accounts WHERE email = ?", (email,)).fetchone()
        salt, expected = user["password"].split(":", 1) if user else ("ghostgrid-login", "00" * 64)
        hashed = await asyncio.to_thread(password_hash, credentials.password, salt)
        if not hmac.compare_digest(hashed, expected) or user is None:
            raise HTTPException(401, "Invalid email or password.")
        user_id = user["id"]

    token = secrets.token_hex(32)
    with store.connect() as db:
        db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (digest(token), user_id, now + SESSION_SECONDS * 1000))
    response.set_cookie("gg_session", token, max_age=SESSION_SECONDS, httponly=True,
                        secure=SECURE_COOKIES, samesite="strict")
    return {"email": email}


@app.post("/api/app/signup", dependencies=[Depends(require_write_header)])
async def signup(request: Request, response: Response, credentials: Credentials):
    return await authenticate(request, response, credentials, signup=True)


@app.post("/api/app/login", dependencies=[Depends(require_write_header)])
async def login(request: Request, response: Response, credentials: Credentials):
    return await authenticate(request, response, credentials, signup=False)


@app.post("/api/app/logout", dependencies=[Depends(require_write_header), Depends(account)])
def logout(request: Request, response: Response):
    with request.app.state.store.connect() as db:
        db.execute("DELETE FROM sessions WHERE token = ?", (digest(request.cookies["gg_session"]),))
    response.delete_cookie("gg_session", secure=SECURE_COOKIES, httponly=True, samesite="strict")
    return {}


@app.get("/api/app/workspace")
def workspace(request: Request, response: Response, user=Depends(account)):
    response.headers["Cache-Control"] = "no-store"
    with request.app.state.store.connect() as db:
        monitors = db.execute("""SELECT id, name, url, state, checked_at, http_code, latency, error
                                 FROM monitors WHERE account_id = ? ORDER BY created_at""", (user["id"],))
        incidents = db.execute("""SELECT i.id, m.name, i.opened_at, i.closed_at, i.evidence FROM incidents i
                                  JOIN monitors m ON m.id = i.monitor_id WHERE m.account_id = ?
                                  ORDER BY i.opened_at DESC LIMIT 50""", (user["id"],))
        return {"email": user["email"], "monitors": [dict(row) for row in monitors],
                "incidents": [dict(row) for row in incidents]}


@app.post("/api/app/monitors", status_code=201, dependencies=[Depends(require_write_header)])
def create_monitor(request: Request, monitor: MonitorInput, user=Depends(account)):
    name = monitor.name.strip()
    if not name:
        raise HTTPException(400, "Enter a monitor name.")
    try:
        url = monitor_url(monitor.url)
    except ValueError:
        raise HTTPException(400, "Enter a public HTTPS hostname on port 443.") from None
    monitor_id = str(uuid4())
    with request.app.state.store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        count = db.execute("SELECT COUNT(*) FROM monitors WHERE account_id = ?", (user["id"],)).fetchone()[0]
        if count >= 5:
            raise HTTPException(409, "This workspace supports five monitors.")
        db.execute("INSERT INTO monitors(id, account_id, name, url, created_at) VALUES (?, ?, ?, ?, ?)",
                   (monitor_id, user["id"], name, url, now_ms()))
    return {"id": monitor_id}


@app.delete("/api/app/monitors/{monitor_id}", dependencies=[Depends(require_write_header)])
def delete_monitor(request: Request, monitor_id: str, user=Depends(account)):
    with request.app.state.store.connect() as db:
        deleted = db.execute("DELETE FROM monitors WHERE id = ? AND account_id = ?", (monitor_id, user["id"]))
        if not deleted.rowcount:
            raise HTTPException(404, "Monitor not found.")
    return {}


@app.post("/api/app/incidents/{incident_id}/diagnosis", dependencies=[Depends(require_write_header)])
async def diagnose_incident(incident_id: int, request: Request, response: Response, user=Depends(account)):
    response.headers["Cache-Control"] = "no-store"
    with request.app.state.store.connect() as db:
        incident = db.execute("""SELECT i.evidence, i.closed_at FROM incidents i
                                 JOIN monitors m ON m.id = i.monitor_id
                                 WHERE i.id = ? AND m.account_id = ?""",
                              (incident_id, user["id"])).fetchone()
    if incident is None:
        raise HTTPException(404, "Incident not found.")

    evidence, closed_at = incident
    recovered = closed_at is not None
    api_key = os.getenv("GEMINI_API_KEY")
    state = request.app.state
    if not api_key:
        return {"source": "local", "reason": "unconfigured", "summary": fallback(evidence, recovered)}
    if state.diagnosis_lock.locked() or now_ms() < state.next_diagnosis:
        return {"source": "local", "reason": "busy", "summary": fallback(evidence, recovered)}
    async with state.diagnosis_lock:
        state.next_diagnosis = now_ms() + 5_000
        summary = await asyncio.to_thread(gemini_summary, api_key, evidence, recovered)
    if summary:
        return {"source": "gemini", "summary": summary}
    return {"source": "local", "reason": "unavailable", "summary": fallback(evidence, recovered)}
