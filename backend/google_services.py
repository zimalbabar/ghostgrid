"""Optional Firebase and Google Cloud adapters; local SQLite remains the offline fallback."""
import logging
import os
import hashlib

logger = logging.getLogger(__name__)
_firebase_app = None


def firebase_app():
    global _firebase_app
    project = os.getenv("GHOSTGRID_FIREBASE_PROJECT") or os.getenv("NEXT_PUBLIC_FIREBASE_PROJECT_ID")
    if not project:
        return None
    if _firebase_app is None:
        import firebase_admin
        from firebase_admin import credentials

        try:
            _firebase_app = firebase_admin.get_app()
        except ValueError:
            _firebase_app = firebase_admin.initialize_app(
                credentials.ApplicationDefault(), {"projectId": project}
            )
    return _firebase_app


def verify_firebase_token(token):
    app = firebase_app()
    if app is None:
        return None
    from firebase_admin import auth

    return auth.verify_id_token(token, app=app, check_revoked=True)


def firestore_client():
    app = firebase_app()
    if app is None:
        return None
    from firebase_admin import firestore

    return firestore.client(app=app)


def save_incident(incident, opened):
    db = firestore_client()
    if db is None:
        return
    doc = db.collection("incidents").document(str(incident["id"]))
    payload = {key: incident[key] for key in ("id", "monitor_id", "account_id", "name", "opened_at", "closed_at", "evidence")}
    doc.set(payload, merge=True)
    if opened:
        send_incident_alert(incident["account_id"], incident["name"], incident["evidence"], recovered=False)
    elif incident["closed_at"]:
        send_incident_alert(incident["account_id"], incident["name"], incident["evidence"], recovered=True)


def save_fcm_token(uid, token):
    db = firestore_client()
    if db is None:
        raise RuntimeError("Firebase is not configured")
    token_id = hashlib.sha256(token.encode()).hexdigest()
    db.collection("users").document(uid).collection("fcm_tokens").document(token_id).set({"token": token})


def send_incident_alert(uid, name, evidence, recovered):
    db = firestore_client()
    if db is None:
        return
    from firebase_admin import messaging

    token_docs = list(db.collection("users").document(uid).collection("fcm_tokens").stream())
    tokens = [doc.to_dict().get("token") for doc in token_docs]
    tokens = [token for token in tokens if token]
    if not tokens:
        return
    title = f"{name} recovered" if recovered else f"{name} is down"
    body = "The service is healthy again." if recovered else str(evidence)[:180]
    message = messaging.MulticastMessage(
        notification=messaging.Notification(title=title, body=body),
        data={"recovered": str(recovered).lower()}, tokens=tokens,
    )
    response = messaging.send_each_for_multicast(message, app=firebase_app())
    for token, result in zip(tokens, response.responses):
        if not result.success and result.exception and "registration-token-not-registered" in str(result.exception):
            db.collection("users").document(uid).collection("fcm_tokens").document(
                hashlib.sha256(token.encode()).hexdigest()
            ).delete()


def configure_cloud_logging():
    if not os.getenv("GHOSTGRID_CLOUD_LOGGING") == "1":
        return
    try:
        import google.cloud.logging

        client = google.cloud.logging.Client(project=os.getenv("GHOSTGRID_GCP_PROJECT"))
        client.setup_logging()
        logger.info("Cloud Logging handler enabled")
    except Exception as error:
        logger.warning("Cloud Logging unavailable (%s)", type(error).__name__)
