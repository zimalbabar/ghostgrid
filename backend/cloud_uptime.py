from datetime import datetime, timedelta, timezone
from functools import lru_cache
import re


def valid_config(project, check_id):
    return bool(re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]+", project)
                and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", check_id))


@lru_cache(maxsize=1)
def monitoring_client(project):
    from google.cloud import monitoring_v3

    import google.auth

    credentials, _ = google.auth.default(
        scopes=["https://www.googleapis.com/auth/cloud-platform"], quota_project_id=project
    )
    return monitoring_v3.MetricServiceClient(credentials=credentials)


def read_uptime(project, check_id):
    from google.cloud import monitoring_v3

    end = datetime.now(timezone.utc)
    request = {
        "name": f"projects/{project}",
        "filter": (
            'metric.type = "monitoring.googleapis.com/uptime_check/check_passed"'
            f' AND metric.labels.check_id = "{check_id}"'
            ' AND resource.type = "uptime_url"'
        ),
        "interval": {"start_time": end - timedelta(minutes=10), "end_time": end},
        "view": monitoring_v3.ListTimeSeriesRequest.TimeSeriesView.FULL,
    }
    regions = {}
    for series in monitoring_client(project).list_time_series(request=request, timeout=5, retry=None):
        region = series.metric.labels.get("checker_location")
        if not region or not series.points:
            continue
        # Cloud Monitoring returns each series' points in reverse chronological order.
        point = series.points[0]
        observed = point.interval.end_time.isoformat()
        if region not in regions or observed > regions[region]["observedAt"]:
            regions[region] = {
                "region": region,
                "passed": point.value.bool_value,
                "observedAt": observed,
            }
    return sorted(regions.values(), key=lambda item: item["region"])
