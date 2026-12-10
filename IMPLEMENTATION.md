# Build GhostGrid from scratch

GhostGrid runs five simulated services behind distinct endpoints. FastAPI issues five parallel HTTP health checks and a sixth check that goes through the Learning Portal, API Gateway, and Authentication. Next.js renders the measured HTTP status, elapsed time, and downstream impact.

## 1. Run the local baseline

Unzip the project, open a terminal in the resulting `ghostgrid` directory, and use Python 3.11 or newer. If you use nvm, run `nvm use 22` in the frontend terminal.

Backend terminal:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Frontend terminal, starting from the project directory:

```sh
cd frontend
npm ci
npm run dev
```

Open [the simulator](http://localhost:3000/demo). Click **Simulate failure**, **Explain incident**, and **Restore service**. The simulated student login uses a fixed synthetic request with no credentials. Use the simulator for the controlled judging demo.

| Check | Healthy | Authentication fault | Recovered |
|---|---|---|---|
| API Gateway health | HTTP 200 | HTTP 200 | HTTP 200 |
| Authentication health | HTTP 200 | HTTP 503 | HTTP 200 |
| Learning Portal health and impact | Healthy | Degraded, direct probe still HTTP 200 | Healthy |
| Synthetic student login | HTTP 200 | HTTP 502 | HTTP 200 |
| Database and Notifications | Healthy | Healthy | Healthy |

Inspect the raw evidence with `curl -fsS http://127.0.0.1:8000/api/status`. You can run the same sequence through the API:

```sh
curl -fsS -X POST -H 'X-GhostGrid-Demo: 1' http://127.0.0.1:8000/api/demo/fault/auth
curl -fsS -X POST -H 'X-GhostGrid-Demo: 1' http://127.0.0.1:8000/api/demo/diagnosis
curl -fsS -X DELETE -H 'X-GhostGrid-Demo: 1' http://127.0.0.1:8000/api/demo/fault/auth
```

## 2. Understand the implementation in build order

1. In `backend/demo.py`, start with `SERVICES` and the health endpoint. The fault switch changes only Authentication's simulator response.
2. Follow `check` and `scan`. Each check measures elapsed time and records the observed HTTP code. The graph marks dependencies of failed services as affected. The synthetic login separately tests the user journey through nested HTTP calls.
3. In `frontend/app/demo/page.jsx`, the UI polls the snapshot. Fault and restore requests also return a fresh snapshot for immediate feedback. `frontend/next.config.mjs` forwards browser API calls to FastAPI.
4. The diagnosis endpoint takes an existing incident snapshot and returns a local explanation or a Vertex AI explanation if configured. It caches the result for that incident.
5. Add Google observability after you can reproduce the full sequence locally. The provided Dockerfile builds the standalone simulator only.

## 3. Deploy the private simulator to Google Cloud

These commands assume an existing billing-enabled Google Cloud project, authenticated gcloud CLI, and permissions to enable APIs, deploy services, and assign roles. Replace the sample project ID and region. This creates billable resources in your project.

```sh
export GHOSTGRID_PROJECT=your-project-id
export GHOSTGRID_REGION=us-central1
export GHOSTGRID_RUNTIME="ghostgrid-runtime@${GHOSTGRID_PROJECT}.iam.gserviceaccount.com"

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  aiplatform.googleapis.com cloudtrace.googleapis.com monitoring.googleapis.com \
  cloudscheduler.googleapis.com --project="$GHOSTGRID_PROJECT"

gcloud iam service-accounts create ghostgrid-runtime --project="$GHOSTGRID_PROJECT"

for role in roles/aiplatform.user roles/cloudtrace.agent roles/monitoring.viewer; do
  gcloud projects add-iam-policy-binding "$GHOSTGRID_PROJECT" \
    --member="serviceAccount:$GHOSTGRID_RUNTIME" --role="$role"
done

gcloud run deploy ghostgrid-demo --source . --project="$GHOSTGRID_PROJECT" \
  --region="$GHOSTGRID_REGION" --no-allow-unauthenticated \
  --service-account="$GHOSTGRID_RUNTIME" --max-instances=1 \
  --concurrency=20 --cpu=1 \
  --set-env-vars="GHOSTGRID_GCP_PROJECT=$GHOSTGRID_PROJECT,GHOSTGRID_CLOUD_TRACE=1"
```

Run the deploy command from the project root. Cloud Build builds the container from the Dockerfile and Artifact Registry stores the image. The standalone simulator keeps fault and incident state in process memory, so a new instance or revision resets the demo. Run one instance for a presenter-led session. Keep the Cloud Run service private because everyone with invoke access shares the simulator controls.

In a dedicated terminal, start an authenticated local proxy. Your Google account needs Cloud Run Invoker on this service.

```sh
gcloud run services proxy ghostgrid-demo --port=8000 \
  --project="$GHOSTGRID_PROJECT" --region="$GHOSTGRID_REGION"
```

Use port 8000 for either the proxy or local Uvicorn. With the proxy running, start Next.js locally as above, open `/demo`, and click **Restore service** once to initialize the cloud snapshot. Open Cloud Trace after running a fault-and-restore sequence and look for `/api/demo/login/portal` and its nested requests. Cloud Logging contains the simulator's incident open and recovery messages.

### Enable Gemini on Vertex AI

Choose a model ID and location available to your Google Cloud project. The simulator uses its Cloud Run service account for credentials.

```sh
export GHOSTGRID_MODEL=your-available-gemini-model-id
gcloud run services update ghostgrid-demo --project="$GHOSTGRID_PROJECT" \
  --region="$GHOSTGRID_REGION" \
  --update-env-vars="GHOSTGRID_VERTEX_MODEL=$GHOSTGRID_MODEL,GHOSTGRID_VERTEX_LOCATION=global"
```

Run the failure again and click **Explain incident**. The dashboard labels successful Vertex AI responses. The same button returns the evidence-based local explanation if Vertex AI is unavailable.

### Add scheduled checks and public reachability

- **Cloud Scheduler** can POST to the private simulator's `/api/demo/check` endpoint. Set the job to run every minute, use OIDC with a dedicated Cloud Run Invoker service account, and set the audience to the Cloud Run service URL without the endpoint path.
- **Cloud Monitoring** can independently probe a public HTTPS endpoint you operate. Create the public uptime check, then add `GHOSTGRID_GCP_UPTIME_CHECK` with that check's ID to the simulator's environment. The dashboard reads the result from the Monitoring API. The measured URL should be the public endpoint you intend to describe during the pitch. Keep the fault controls on the private simulator service.

## 4. Extend the hosted version

The production dashboard can remain on Next.js with authenticated forwarding to FastAPI. The main workspace can mirror incident history to Firestore and send FCM notifications when configured; the university simulator remains an in-process demo. Follow [FIREBASE_SETUP.md](FIREBASE_SETUP.md) for Firebase setup. Moving monitor/check state out of SQLite and replacing polling with Firestore listeners are still future scaling work.
