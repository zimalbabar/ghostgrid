"""Manage public Google uptime checks independently of the local incident scheduler."""
import asyncio
import logging
import os
from threading import Lock
from urllib.parse import urlsplit

from .cloud_uptime import read_uptime, valid_config

logger = logging.getLogger(__name__)
mutation_lock = Lock()


def workspace_project():
    project = os.getenv("GHOSTGRID_GCP_PROJECT", "")
    return project if os.getenv("GHOSTGRID_GCM_WORKSPACE") == "1" and valid_config(project, "check") else ""


def config_client(project):
    import google.auth
    from google.cloud import monitoring_v3

    credentials, _ = google.auth.default(
        scopes=["https://www.googleapis.com/auth/cloud-platform"], quota_project_id=project
    )
    return monitoring_v3.UptimeCheckServiceClient(credentials=credentials)


def ensure_check(store, monitor_id, project):
    from google.protobuf.duration_pb2 import Duration

    with mutation_lock:
        with store.connect() as db:
            monitor = db.execute("SELECT url, google_check_name FROM monitors WHERE id = ?", (monitor_id,)).fetchone()
        if monitor is None:
            return None
        if monitor["google_check_name"]:
            return monitor["google_check_name"]

        client = config_client(project)
        parent = f"projects/{project}"
        display_name = f"GhostGrid {monitor_id}"
        # Recover the existing remote check if a previous create succeeded before SQLite saved the ID.
        check = next((item for item in client.list_uptime_check_configs(
            request={"parent": parent}, timeout=8, retry=None
        ) if item.display_name == display_name), None)
        if check is None:
            url = urlsplit(monitor["url"])
            path = url.path or "/"
            if url.query:
                path += "?" + url.query
            check = client.create_uptime_check_config(request={
                "parent": parent,
                "uptime_check_config": {
                    "display_name": display_name,
                    "monitored_resource": {
                        "type": "uptime_url", "labels": {"project_id": project, "host": url.hostname}
                    },
                    "http_check": {
                        "path": path, "port": 443, "use_ssl": True, "validate_ssl": True,
                        "request_method": "GET",
                    },
                    "period": Duration(seconds=60),
                    "timeout": Duration(seconds=10),
                },
            }, timeout=8, retry=None)
        with store.connect() as db:
            db.execute("UPDATE monitors SET google_check_name = ? WHERE id = ?", (check.name, monitor_id))
        return check.name


def delete_check(name):
    from google.api_core.exceptions import NotFound

    _, project, _, _ = name.split("/")
    try:
        config_client(project).delete_uptime_check_config(request={"name": name}, timeout=8, retry=None)
    except NotFound:
        pass


async def monitor_workspace_uptime(store, readings, project):
    while True:
        with store.connect() as db:
            monitors = db.execute("SELECT id, google_check_name FROM monitors ORDER BY created_at").fetchall()
        for monitor in monitors:
            monitor_id = monitor["id"]
            try:
                name = monitor["google_check_name"] or await asyncio.to_thread(
                    ensure_check, store, monitor_id, project
                )
                if name is None:
                    continue
                _, check_project, _, check_id = name.split("/")
                regions = await asyncio.to_thread(read_uptime, check_project, check_id)
                readings[monitor_id] = {"status": "ready" if regions else "no_data", "regions": regions}
            except Exception as error:
                logger.warning("Workspace Google check %s failed (%s)", monitor_id, type(error).__name__)
                readings[monitor_id] = {"status": "unavailable", "regions": []}
        for monitor_id in readings.keys() - {monitor["id"] for monitor in monitors}:
            readings.pop(monitor_id, None)
        await asyncio.sleep(60)
