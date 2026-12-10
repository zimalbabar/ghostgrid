# GhostGrid

For the university simulator and Google Cloud setup, start with [IMPLEMENTATION.md](IMPLEMENTATION.md).

See [ARCHITECTURE.md](ARCHITECTURE.md) for an honest inventory of the running code versus the Firebase-backed zero-cost target, and [.env.example](.env.example) for optional integration settings.
To enable Firebase sign-in, Firestore incident persistence, and push alerts, follow [FIREBASE_SETUP.md](FIREBASE_SETUP.md).

A single-instance SaaS MVP for monitoring public HTTPS health endpoints. Each account owns a private workspace with up to five monitors.

## Run locally

Requires Python 3.11+ and Node.js 22. Start FastAPI from the project root:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
python -m uvicorn backend.main:app --reload --port 8000
```

In a second terminal, start Next.js:

```sh
cd frontend
npm install
npm run dev
```

Open http://localhost:3000. FastAPI's documentation is at http://127.0.0.1:8000/docs. The backend reuses the existing project-root `ghostgrid.sqlite` database. Run a single backend process for that database.

1. Create a workspace with your email and a password of at least 12 characters.
2. Add a monitor using a public HTTPS endpoint that you operate. For a quick check, use `https://example.com/`.
3. The worker checks each endpoint about every 30 seconds. Two consecutive successful checks confirm health. Two consecutive failed checks open an incident. Two successful checks after a failure close it.
4. Sign out and sign in again to see the same monitors and incident history.

Checks use HTTPS on port 443, public IPv4 DNS, and a five-second deadline. The worker expects a 2xx response and does not follow redirects.

Visit http://localhost:3000/demo for the university simulator. Use **Simulate failure** and **Restore service** to verify the live HTTP check transitions.

For a private pilot, run one FastAPI worker and persist the SQLite file. Set `GHOSTGRID_DB` to an absolute path, `GHOSTGRID_SECURE_COOKIES=1` when serving over HTTPS, and `GHOSTGRID_DEMO=0` to disable demo endpoints. Set `GHOSTGRID_API_ORIGIN` before building Next.js when FastAPI uses a different address. If you change FastAPI's local port, set `GHOSTGRID_DEMO_ORIGIN` to its local address when the demo is enabled.

## GDG hackathon build

GhostGrid turns real uptime measurements into incident history, and Google Gemini explains the evidence and suggests what to check next. The monitoring worker opens and closes incidents independently of Gemini.

Enable Gemini with a key from [Google AI Studio](https://aistudio.google.com/apikey). In the terminal that runs FastAPI, load the key as a backend-only environment variable and restart Uvicorn:

```sh
# zsh prompts for the key without echoing it or putting it in shell history.
read -rs 'GEMINI_API_KEY?Gemini API key: '
export GEMINI_API_KEY
python -m uvicorn backend.main:app --reload --port 8000
```

Set `GEMINI_MODEL` to a model currently available to your AI Studio project. In the workspace, add `https://httpbingo.org/status/503`, wait for the incident to open, then click **Explain incident**. The request sends the monitor's recorded failure evidence and recovery status. The API provides a local explanation when Gemini is unavailable or unconfigured.

### Google Cloud deployment design

The current prototype runs locally with SQLite accounts and monitoring state. Firebase Authentication, Firestore incident persistence, FCM alerts, and Cloud Logging are available when configured; Gemini and the simulator's Cloud Monitoring panel remain optional. See [ARCHITECTURE.md](ARCHITECTURE.md) for the implementation status and [FIREBASE_SETUP.md](FIREBASE_SETUP.md) to configure Google services.

For a managed SaaS deployment, run Next.js and FastAPI as Cloud Run services, migrate the SQLite schema to Cloud SQL for PostgreSQL, and extract the monitoring loop into a separate Cloud Run Job. Cloud Scheduler starts the job at a minute-based cadence. The worker should atomically claim due monitors and make check writes idempotent across retries. Use Secret Manager for credentials and Cloud Logging and Cloud Monitoring for application and worker observability. Add Google sign-in through Identity Platform when the SaaS needs managed identity, with an explicit way to link existing accounts. These managed services describe the target deployment and require provisioning and application migration.

### Use Google Cloud Monitoring independently of Gemini

1. Enable the Monitoring API in your Google Cloud project. In Cloud Monitoring, create a public HTTPS uptime check for a health endpoint you operate. Copy its uptime-check ID from the configuration pane. Use a public demo endpoint whose status is suitable for sharing on the simulator page.
2. Install the optional Google client with `python -m pip install -r backend/requirements-google.txt`.
3. Locally, run `gcloud auth application-default login` using a Google identity with Monitoring Viewer access to the project. On Google Cloud, attach a service account with that role.
4. Set `GHOSTGRID_GCP_PROJECT` to the project that owns the uptime check and `GHOSTGRID_GCP_UPTIME_CHECK` to the check ID in the FastAPI terminal, then restart FastAPI. Open `/demo` and view the Cloud Monitoring panel once samples arrive.

The panel reads recent public-URL check results, one latest sample per Google checker location. It displays source timestamps and caches reads for 30 seconds. Google measurements and the simulator's local checks are independent. Provisioning checks per SaaS tenant and correlating the two signals into incidents are future work.
# ghostgrid
