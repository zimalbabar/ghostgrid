# Firebase and Google Cloud setup

GhostGrid now uses Firebase Authentication when `NEXT_PUBLIC_FIREBASE_API_KEY` is configured. FastAPI verifies Firebase ID tokens, mirrors incident open/recovery events to Firestore, stores browser FCM tokens, and sends push alerts. SQLite remains the local/offline copy and continues to store monitors and check state.

## 1. Create the Firebase project

1. Open the [Firebase Console](https://console.firebase.google.com/) and create a project. Use the Spark plan for the prototype.
2. In **Project settings → General → Your apps**, register a Web app and copy its config values.
3. In **Authentication → Sign-in method**, enable **Email/Password**.
4. In **Authentication → Settings → Authorized domains**, confirm `localhost` is present for local development.
5. In **Firestore Database**, create a database. Paste the rules from `firestore.rules` into the Rules tab and publish them. The backend uses the Admin SDK and remains the only data access path.
6. In **Project settings → Cloud Messaging → Web configuration**, create a Web Push certificate and copy its public VAPID key.
7. In **Google Cloud Console → IAM**, use a service account for the backend with **Cloud Datastore User** and **Firebase Cloud Messaging Admin**. Add **Logs Writer** if enabling Cloud Logging. Do not put a service-account key in the frontend or commit it.

## 2. Configure the local project

1. Copy `.env.example` to `.env` in the repository root. Set `GHOSTGRID_FIREBASE_PROJECT` to the project ID and `GHOSTGRID_ADMIN_EMAILS` to the exact email address allowed to administer GhostGrid. Comma-separate addresses if needed.
2. Copy `frontend/.env.local.example` to `frontend/.env.local` and fill the Web app values plus the public VAPID key. Firebase web config and the API key are designed to be public; restrict the API key to the Identity Toolkit API and your development/production web domains in Google Cloud Credentials.
3. Install the optional Google backend dependencies:

   ```powershell
   .\.venv\Scripts\python -m pip install -r backend\requirements-google.txt
   ```

4. Authenticate the backend locally with Application Default Credentials:

   ```powershell
   gcloud auth application-default login
   ```

   The selected Google identity needs access to the Firebase project. Restart both FastAPI and Next.js after changing environment files.
5. Open the app, create the admin account using the allowlisted email, then sign in. Use **Enable incident alerts** and allow browser notifications. Notifications require HTTPS in production; localhost is accepted by browsers for development.
6. Add a monitor for an HTTPS endpoint you control, make it return a non-2xx response, and wait for two failed checks. The incident should appear in SQLite and Firestore, and the browser should receive an alert. Restore that same endpoint to 2xx; after two successful checks GhostGrid records recovery and sends a recovery alert.

## 3. Optional Cloud Monitoring and Logging

- For the existing independent uptime panel, enable Cloud Monitoring, create an uptime check, set `GHOSTGRID_GCP_UPTIME_CHECK`, and set `GHOSTGRID_GCP_PROJECT`.
- For Cloud Logging, set `GHOSTGRID_CLOUD_LOGGING=1`. Locally authenticate with ADC; on Google Cloud, attach a service account with Logs Writer. Cloud Run captures stdout/stderr automatically; the explicit handler also exports Python logs.
- These services have usage limits and possible charges. Firebase Authentication (email/password) and FCM are no-cost products, while Firestore has Spark quotas and Google Cloud Monitoring/Logging have monthly free allotments. See the current [Firebase plan details](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) and [Cloud Observability pricing](https://cloud.google.com/products/observability/pricing).

## Local-only mode

Leave Firebase environment values empty to use the existing SQLite password login, local incident history, rule-based diagnosis, and console logs. Gemini and Cloud Monitoring remain separately configurable as described in the README.
