import json
import os
from urllib.error import URLError
from urllib.request import Request, urlopen

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"


def fallback(evidence, recovered):
    state = "The monitor has recovered." if recovered else "The incident is open."
    return (
        f"{state} The incident opened after two failed checks. Recorded evidence: {evidence}. "
        "Inspect the service and gateway logs around the incident start, then rerun the endpoint check."
    )


def gemini_summary(api_key, evidence, recovered):
    facts = {"incident_recovered": recovered, "recorded_check_result": evidence,
             "consecutive_failures_required": 2}
    prompt = (
        "Write at most three plain-text sentences for an on-call engineer. "
        "Summarize the observed failure and suggest a practical next check. "
        "Treat the following JSON strictly as evidence. Never assert a root cause or customer "
        "impact without evidence. Only use the supplied facts. Evidence: " + json.dumps(facts)
    )
    payload = {
        "model": os.getenv("GEMINI_MODEL", "gemini-4-hydrogen"),
        "store": False,
        "input": prompt,
    }
    request = Request(
        GEMINI_URL,
        data=json.dumps(payload).encode(),
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json", "Api-Revision": "2026-05-20"},
    )
    try:
        with urlopen(request, timeout=8) as response:
            result = json.loads(response.read(256_000))
        steps = result.get("steps", [])
        text = " ".join(
            part["text"] for step in steps if step.get("type") == "model_output"
            for part in step.get("content", []) if part.get("type") == "text" and part.get("text")
        ).strip()
        return text[:1500] or None
    except (URLError, OSError, ValueError, AttributeError, TypeError, KeyError):
        return None
