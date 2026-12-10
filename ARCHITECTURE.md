# GhostGrid prototype architecture

## Current implementation

```text
Next.js UI ──rewrites /api──> FastAPI
                                ├── Python university-service simulator
                                ├── Firebase Auth ID token verification (optional)
                                ├── SQLite accounts, monitors, checks; Firestore incident mirror
                                ├── Pinned HTTPS health probes (30-second cadence)
                                ├── Google AI Studio Gemini (optional diagnosis)
                                ├── Firebase Cloud Messaging incident/recovery alerts (optional)
                                ├── Cloud Logging export (optional)
                                └── Google Cloud Monitoring (optional simulator panel)
```

The local path remains the default when Firebase settings are empty. With Firebase enabled, the browser uses Firebase email/password sign-in, FastAPI verifies ID tokens, Firestore receives and serves incident history (with SQLite fallback), and the backend can send FCM alerts. Monitors and check state stay in SQLite. Cloud Logging export is opt-in. Setup steps are in [FIREBASE_SETUP.md](FIREBASE_SETUP.md).

## Target zero-cost prototype

| Component | Target | Current status |
|---|---|---|
| Frontend | Next.js + Tailwind | Next.js is present; styles currently use hand-written CSS, not Tailwind |
| API | FastAPI + Python simulator | Implemented |
| Health checks | HTTPX | HTTPX measures the internal simulator path; user supplied public endpoints still use pinned standard-library HTTPS to prevent DNS rebinding/SSRF |
| Diagnosis | Gemini API via AI Studio key | Optional Gemini integration exists; configure a currently available model in `GEMINI_MODEL` |
| Admin login | Firebase Authentication | Integrated when configured; SQLite auth remains local fallback |
| Incident storage | Cloud Firestore | Integrated incident mirror/read path; SQLite fallback and monitor store remain |
| Monitoring | Cloud Monitoring | Optional uptime-check display exists on `/demo`; it does not replace the app's own monitor worker |
| Logs | Cloud Logging | Optional Python log export via `GHOSTGRID_CLOUD_LOGGING=1`; stdout otherwise |
| Alerts | Firebase Cloud Messaging | Browser token registration and incident/recovery push are integrated when configured |

## Intended rollout

1. Configure Firebase credentials and an admin allowlist using [FIREBASE_SETUP.md](FIREBASE_SETUP.md).
2. Replace local monitor/check storage with a shared database before scaling beyond one FastAPI process; SQLite remains single-instance storage.
3. Keep the university simulator in-process for the prototype. Cloud Monitoring remains an independent public uptime signal.
4. Tailwind is not yet installed; the frontend still uses its existing CSS. HTTPX is used for the simulator's internal health checks; public user-supplied endpoints keep the pinned HTTPS probe to retain SSRF protections.

Some cloud features require Firebase/Google project setup and ADC; they are not active in a fresh local checkout.

## Cost notes

“Zero cost” means a small prototype can fit within current no-cost quotas; it is not a guarantee of unlimited use. Firebase Authentication (excluding phone/SMS flows) and FCM are listed as no-cost products. Firestore has daily Spark quotas and stops serving the affected product when its Spark quota is exceeded. Cloud Logging and Cloud Monitoring have usage-based pricing with monthly free allotments. Review the live [Firebase plan details](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) and [Google Cloud Observability pricing](https://cloud.google.com/products/observability/pricing) before enabling a billable Google Cloud project.
