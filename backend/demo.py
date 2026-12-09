import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from time import monotonic, perf_counter
from urllib.error import HTTPError
from urllib.request import urlopen
from uuid import uuid4

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response

from .cloud_uptime import read_uptime, valid_config as valid_uptime_config

router = APIRouter()
logger = logging.getLogger("uvicorn.error")
SERVICES = {
    "gateway": "API Gateway",
    "auth": "Authentication",
    "database": "Database",
    "portal": "Learning Portal",
    "notifications": "Notifications",
}
DEPENDENCIES = {"portal": ["gateway", "auth"], "auth": ["database"]}
LOGIN_PATH = ["portal", "gateway", "auth"]


def origin():
    return os.getenv("GHOSTGRID_DEMO_ORIGIN", "http://127.0.0.1:8000").rstrip("/")


def check(path):
    started = perf_counter()
    try:
        with urlopen(origin() + path, timeout=2) as response:
            code = response.status
    except HTTPError as error:
        code = error.code
        error.close()
    except OSError:
        code = None
    return {"code": code, "latencyMs": round((perf_counter() - started) * 1000, 1)}


async def scan(app):
    checks = await asyncio.gather(
        *(asyncio.to_thread(check, f"/api/demo/health/{key}") for key in SERVICES),
        asyncio.to_thread(check, "/api/demo/login/portal"),
    )
    services = [
        {"id": key, "name": name, "status": "Healthy" if result["code"] == 200 else "Failed", **result}
        for (key, name), result in zip(SERVICES.items(), checks[:-1])
    ]
    failed = {service["id"] for service in services if service["status"] == "Failed"}
    affected = set(failed)
    for _ in DEPENDENCIES:
        affected.update(key for key, deps in DEPENDENCIES.items() if affected.intersection(deps))
    login = checks[-1]
    if login["code"] != 200:
        affected.add("portal")
    for service in services:
        if service["id"] in affected - failed:
            service["status"] = "Degraded"

    state = app.state
    checked_at = datetime.now(timezone.utc).isoformat()
    if affected and (not state.demo_incident or "recoveredAt" in state.demo_incident):
        state.demo_incident = {"id": uuid4().hex, "openedAt": checked_at}
        logger.info("demo_incident_open %s", json.dumps(state.demo_incident))
    if not affected and state.demo_incident and "recoveredAt" not in state.demo_incident:
        state.demo_incident = {**state.demo_incident, "recoveredAt": checked_at}
        logger.info("demo_incident_recovered %s", json.dumps(state.demo_incident))
    direct = ", ".join(SERVICES[key] for key in SERVICES if key in failed)
    if direct:
        summary = f"Direct health checks failed for {direct}."
    elif affected:
        summary = "Direct health checks passed, but the synthetic login failed."
    else:
        summary = "All five health checks and the synthetic login passed."
    if login["code"] != 200:
        summary += " A student may be unable to sign in. Inspect the login request path and failing service logs, then rerun the check."
    state.demo_snapshot = {
        "services": services, "checkedAt": checked_at, "dependencies": DEPENDENCIES,
        "login": {**login, "path": LOGIN_PATH}, "diagnosis": summary, "incident": state.demo_incident,
    }
    return state.demo_snapshot


def init_demo(app):
    app.state.auth_unavailable = False
    app.state.demo_snapshot = {"services": [], "checkedAt": None}
    app.state.demo_incident = None
    app.state.demo_lock = asyncio.Lock()
    app.state.demo_ai_lock = asyncio.Lock()
    app.state.demo_ai_cache = None
    app.state.uptime_lock = asyncio.Lock()
    app.state.uptime_cache = (0, None)


async def monitor_demo(app):
    while True:
        async with app.state.demo_lock:
            await scan(app)
        await asyncio.sleep(2)


@router.get("/api/status")
def status(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return request.app.state.demo_snapshot


@router.get("/api/demo/health/{service}")
def health(service: str, request: Request):
    if service not in SERVICES:
        raise HTTPException(404)
    if service == "auth" and request.app.state.auth_unavailable:
        raise HTTPException(503, "Authentication unavailable")
    return {"available": True}


@router.get("/api/demo/login/{step}", include_in_schema=False)
async def login(step: str, request: Request):
    if step not in LOGIN_PATH:
        raise HTTPException(404)
    if step == "auth":
        if request.app.state.auth_unavailable:
            raise HTTPException(503, "Authentication unavailable")
        return {"signedIn": True}
    next_step = LOGIN_PATH[LOGIN_PATH.index(step) + 1]
    result = await asyncio.to_thread(check, f"/api/demo/login/{next_step}")
    if result["code"] != 200:
        raise HTTPException(502, f"Login request failed at {next_step}")
    return {"signedIn": True}


@router.api_route("/api/demo/fault/auth", methods=["POST", "DELETE"], include_in_schema=False)
async def fault(request: Request):
    if request.headers.get("x-ghostgrid-demo") != "1":
        raise HTTPException(403, "Invalid request origin.")
    async with request.app.state.demo_lock:
        request.app.state.auth_unavailable = request.method == "POST"
        return await scan(request.app)


@router.post("/api/demo/check", include_in_schema=False)
async def run_check(request: Request):
    async with request.app.state.demo_lock:
        return await scan(request.app)


def vertex_explanation(snapshot):
    from google import genai
    from google.genai import types

    client = genai.Client(
        vertexai=True, project=os.environ["GHOSTGRID_GCP_PROJECT"],
        location=os.getenv("GHOSTGRID_VERTEX_LOCATION", "global"),
        http_options=types.HttpOptions(timeout=8000),
    )
    try:
        result = client.models.generate_content(
            model=os.environ["GHOSTGRID_VERTEX_MODEL"],
            contents=json.dumps({key: snapshot[key] for key in ("services", "login", "dependencies")}),
            config=types.GenerateContentConfig(
                system_instruction="Explain only the supplied evidence in up to three sentences. "
                "Distinguish direct failures from user impact. Suggest a next diagnostic step.",
                max_output_tokens=300,
            ),
        )
        return result.text.strip() if result.text else None
    finally:
        client.close()


@router.post("/api/demo/diagnosis", include_in_schema=False)
async def diagnosis(request: Request):
    if request.headers.get("x-ghostgrid-demo") != "1":
        raise HTTPException(403)
    state = request.app.state
    async with state.demo_ai_lock:
        snapshot = state.demo_snapshot
        incident = snapshot.get("incident")
        if not incident or "recoveredAt" in incident:
            raise HTTPException(409, "No open incident")
        if state.demo_ai_cache and state.demo_ai_cache[0] == incident["id"]:
            return state.demo_ai_cache[1]
        text = None
        if os.getenv("GHOSTGRID_GCP_PROJECT") and os.getenv("GHOSTGRID_VERTEX_MODEL"):
            try:
                text = await asyncio.to_thread(vertex_explanation, snapshot)
            except Exception as error:
                logger.warning("Vertex diagnosis unavailable (%s)", type(error).__name__)
        result = {"source": "vertex" if text else "rules", "text": text or snapshot["diagnosis"]}
        state.demo_ai_cache = (incident["id"], result)
        return result


@router.get("/api/demo/google-uptime", include_in_schema=False)
async def google_uptime(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    project = os.getenv("GHOSTGRID_GCP_PROJECT", "")
    check_id = os.getenv("GHOSTGRID_GCP_UPTIME_CHECK", "")
    if not valid_uptime_config(project, check_id):
        return {"status": "unconfigured", "regions": []}
    state = request.app.state
    async with state.uptime_lock:
        expires, cached = state.uptime_cache
        if monotonic() < expires:
            return cached
        try:
            regions = await asyncio.to_thread(read_uptime, project, check_id)
            result = {"status": "ready" if regions else "no_data", "regions": regions}
        except Exception as error:
            logger.warning("Google Cloud Monitoring unavailable (%s)", type(error).__name__)
            result = {"status": "unavailable", "regions": []}
        state.uptime_cache = (monotonic() + 30, result)
        return result


@asynccontextmanager
async def demo_lifespan(app):
    init_demo(app)
    yield


# Standalone cloud simulator. Scheduler and demo actions initiate scans.
app = FastAPI(title="GhostGrid Simulator", lifespan=demo_lifespan)
app.include_router(router)


if os.getenv("GHOSTGRID_CLOUD_TRACE") == "1":
    from opentelemetry.exporter.cloud_trace import CloudTraceSpanExporter
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.instrumentation.urllib import URLLibInstrumentor
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    tracer_provider = TracerProvider()
    exporter = CloudTraceSpanExporter(project_id=os.environ["GHOSTGRID_GCP_PROJECT"])
    tracer_provider.add_span_processor(BatchSpanProcessor(exporter))
    FastAPIInstrumentor.instrument_app(app, tracer_provider=tracer_provider)
    URLLibInstrumentor().instrument(tracer_provider=tracer_provider)
