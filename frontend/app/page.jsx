'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import DashboardShell from '../components/dashboard-shell';

async function api(path, method = 'GET', body) {
  const send = token => fetch('/api/app/' + path, {
    method,
    headers: { 'X-GhostGrid-App': '1', ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }) },
    body: body ? JSON.stringify(body) : undefined, cache: 'no-store',
  });
  let token = typeof window !== 'undefined' ? sessionStorage.getItem('gg_firebase_token') : null;
  let response = await send(token);
  if (response.status === 401 && token && sessionStorage.getItem('gg_firebase_refresh')) {
    try {
      const refreshed = await fetch(`https://securetoken.googleapis.com/v1/token?key=${firebaseApiKey}`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sessionStorage.getItem('gg_firebase_refresh') }),
      });
      const credentials = await refreshed.json();
      if (refreshed.ok) {
        token = credentials.id_token;
        sessionStorage.setItem('gg_firebase_token', token);
        sessionStorage.setItem('gg_firebase_refresh', credentials.refresh_token);
        response = await send(token);
      }
    } catch { /* The original API response will prompt the user to sign in again. */ }
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(typeof data.detail === 'string' ? data.detail : 'Request failed. Check the form or try again.'), {
      status: response.status,
    });
  }
  return data;
}

const firebaseApiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;

async function firebasePasswordAuth(email, password, signup) {
  const operation = signup ? 'signUp' : 'signInWithPassword';
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${operation}?key=${firebaseApiKey}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message?.replaceAll('_', ' ').toLowerCase() || 'Firebase sign-in failed.');
  sessionStorage.setItem('gg_firebase_token', data.idToken);
  sessionStorage.setItem('gg_firebase_refresh', data.refreshToken);
}

function Notifications({ onError }) {
  const [state, setState] = useState('');
  async function enable() {
    try {
      if (!('Notification' in window) || !('serviceWorker' in navigator)) throw new Error('Browser notifications are not supported here.');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Allow notifications in your browser to receive incident alerts.');
      const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
      const appSdk = await import(/* webpackIgnore: true */ 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js');
      const messagingSdk = await import(/* webpackIgnore: true */ 'https://www.gstatic.com/firebasejs/13.4.0/firebase-messaging.js');
      const app = appSdk.initializeApp({
        apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
        projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
        messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
      }, 'ghostgrid-alerts');
      const messaging = messagingSdk.getMessaging(app);
      const token = await messagingSdk.getToken(messaging, {
        vapidKey: process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY, serviceWorkerRegistration: registration,
      });
      if (!token) throw new Error('Firebase did not issue a notification token.');
      await api('notifications/token', 'POST', { token });
      messagingSdk.onMessage(messaging, payload => {
        if (payload.notification) new Notification(payload.notification.title || 'GhostGrid incident', { body: payload.notification.body || '' });
      });
      setState('Alerts enabled');
    } catch (error) { onError(error.message); }
  }
  return <button type="button" onClick={enable}>{state || 'Enable incident alerts'}</button>;
}

function IncidentDiagnosis({ id }) {
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function explain() {
    setPending(true);
    setError('');
    try {
      setResult(await api('incidents/' + id + '/diagnosis', 'POST'));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return <div className="diagnosis">
    <button disabled={pending} onClick={explain}><span className="explain-icon" aria-hidden="true">✧</span> {pending ? 'Analyzing…' : 'Explain incident'}</button>
    {error && <p role="status">{error}</p>}
    {result && <div role="status">
      <strong>{result.source === 'gemini' ? 'Gemini explanation' : 'Local explanation'}</strong>
      <p>{result.summary}</p>
    </div>}
  </div>;
}

function GoogleMonitorReadings({ reading }) {
  if (reading.status !== 'ready') {
    const labels = { pending: 'Setting up', no_data: 'Waiting for readings', unavailable: 'Unavailable' };
    return <span>{labels[reading.status]}</span>;
  }
  const passed = reading.regions.filter(region => region.passed).length;
  return <details className="uptime-readings">
    <summary className={passed === reading.regions.length ? 'healthy' : 'failed'}>
      <span className="region-bars" aria-hidden="true">{reading.regions.map(region =>
        <span key={region.region} className={region.passed ? 'healthy' : 'failed'} />)}</span>
      {passed}/{reading.regions.length} regions passed
    </summary>
    <ul>{reading.regions.map(region => <li key={region.region}>
      {region.region} · {region.passed ? 'Passed' : 'Failed'} · {new Date(region.observedAt).toLocaleTimeString()}
    </li>)}</ul>
  </details>;
}

export default function Workspace() {
  const [workspace, setWorkspace] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [signIn, setSignIn] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const monitorDialog = useRef(null);
  const signedIn = Boolean(workspace);

  const refresh = useCallback(async (showAuthError = false) => {
    const version = ++revision.current;
    try {
      const result = await api('workspace');
      if (version === revision.current) setWorkspace(result);
    } catch (failure) {
      if (version !== revision.current) return;
      if (failure.status === 401) setWorkspace(null);
      if (failure.status !== 401 || showAuthError) setError(failure.message);
    } finally {
      if (version === revision.current) setLoaded(true);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!signedIn) return;
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [signedIn, refresh]);

  async function submit(event, path) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    if (firebaseApiKey && (path === 'login' || path === 'signup')) {
      setBusy(true); setError('');
      try {
        await firebasePasswordAuth(values.email, values.password, path === 'signup');
        form.reset();
        await refresh(true);
      } catch (failure) { setError(failure.message); }
      finally { setBusy(false); }
      return;
    }
    await mutate(path, values, async () => {
      form.reset();
      if (path === 'monitors') monitorDialog.current?.close();
      await refresh();
    });
  }

  async function mutate(path, body, success) {
    setBusy(true);
    setError('');
    try {
      await api(path, 'POST', body);
      await success();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeMonitor(monitor) {
    if (!window.confirm(`Remove "${monitor.name}" and stop monitoring its endpoint?`)) return;
    setBusy(true);
    setError('');
    try {
      await api('monitors/' + monitor.id, 'DELETE');
      await refresh();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    void mutate('logout', undefined, () => {
      sessionStorage.removeItem('gg_firebase_token');
      sessionStorage.removeItem('gg_firebase_refresh');
      revision.current++;
      setWorkspace(null);
      setSignIn(true);
      setFilter('');
      setShowPassword(false);
    });
  }

  const monitors = workspace?.monitors ?? [];
  const incidents = workspace?.incidents ?? [];
  const states = { pending: 'Waiting for confirmation', healthy: 'Healthy', down: 'Down' };

  const query = filter.trim().toLowerCase();
  const visibleMonitors = monitors.filter(m => `${m.name} ${m.url}`.toLowerCase().includes(query));
  const regionCount = new Set(monitors.flatMap(m => m.google_uptime?.regions?.map(r => r.region) ?? [])).size;
  const healthyCount = monitors.filter(m => m.state === 'healthy').length;
  const downCount = monitors.filter(m => m.state === 'down').length;
  const openCount = incidents.filter(i => !i.closed_at).length;

  if (!signedIn) return <div className="access-layout">
    <main className="access-main">
      <Link className="brand access-brand" href="/">
        <span className="brand-icon" aria-hidden="true">◈</span> GhostGrid
      </Link>
      <section className="access-content" aria-labelledby="access-title">
        <h1 id="access-title">{signIn ? 'Sign in to GhostGrid' : 'Create your workspace'}</h1>
        <p>{signIn ? 'View your monitors and incident history.' : 'Set up a workspace to monitor your HTTPS endpoints.'}</p>
        {error && <p id="message" role="status">{error}</p>}
        {!loaded ? <p role="status">Loading workspace…</p> :
          <form onSubmit={event => submit(event, signIn ? 'login' : 'signup')}>
            <label>Email<input type="email" name="email" autoComplete="email" maxLength={254}
              placeholder="you@example.com" required /></label>
            <div className="password-field"><label>Password<input type={showPassword ? "text" : "password"} name="password" placeholder="Enter your password"
              autoComplete={signIn ? 'current-password' : 'new-password'}
              minLength={signIn ? undefined : 12} maxLength={128} required /></label>
              <button type="button" className="password-toggle" aria-pressed={showPassword}
                onClick={() => setShowPassword(!showPassword)}>Show password</button>
            </div>
            <button className="primary" disabled={busy}>
              {busy ? 'Please wait…' : signIn ? 'Sign in' : 'Create workspace'}
            </button>
            <button className="access-switch" type="button" disabled={busy}
              onClick={() => { setSignIn(!signIn); setError(''); }}>
              {signIn ? 'Create an account' : 'Use an existing account'}
            </button>
          </form>}
      </section>
    </main>
    <aside className="access-demo" aria-labelledby="access-demo-title">
      <div className="access-demo-content">
        <p className="simulator-label">Outage simulator</p>
        <h2 id="access-demo-title">See how an outage spreads</h2>
        <p>In the simulator, failing Authentication interrupts student login while the gateway stays reachable.</p>
        <div className="trace-card"><div className="trace-heading"><strong>Dependency trace</strong><span>3 services</span></div>
        <dl className="access-preview" aria-label="Example simulator incident">
          <div><dt>API Gateway<small>Responding to checks</small></dt><dd className="state healthy">Reachable</dd></div>
          <div><dt>Authentication<small>HTTP 503</small></dt><dd className="state failed">Failed</dd></div>
          <div><dt>Student login<small>Blocked upstream</small></dt><dd className="state degraded">Affected</dd></div>
        </dl></div>
        <Link className="demo-link" href="/demo">Open simulator <span aria-hidden="true">↗</span></Link>
      </div>
    </aside>
  </div>;

  return <DashboardShell page="workspace" email={workspace.email} status={regionCount > 0 && workspace.google_uptime_enabled ? <span className="state healthy">{regionCount} Google Cloud regions reporting</span> : null} actions={<>
    {firebaseApiKey && <Notifications onError={setError} />}
    <button disabled={busy} onClick={logout}>Sign out</button>
  </>}>
    <section className="intro page-heading">
      <div><h1>Workspace</h1><p>Monitor HTTPS endpoints and review incidents across your workspace.</p></div>
      <button className="primary" onClick={() => {
        setError('');
        monitorDialog.current?.showModal();
      }}><span aria-hidden="true">＋</span> Add monitor</button>
    </section>
    {error && <p id="message" role="status">{error}</p>}
      <section className="overview workspace-summary" aria-label="Workspace status">
        <div><span>Monitors</span><div><strong>{monitors.length}</strong><span>HTTPS endpoints</span></div></div>
        <div><span>Healthy</span><div><strong className="healthy">{healthyCount}</strong><span>{monitors.length ? Math.round(100 * healthyCount / monitors.length) + "% passing" : "No monitors"}</span></div></div>
        <div><span>Down</span><div><strong className="failed">{downCount}</strong><span>Failing checks</span></div></div>
        <div><span>Open incidents</span><div><strong>{openCount}</strong><span>Unresolved</span></div></div>
      </section>
      <section className="workspace-monitors" aria-labelledby="monitors-heading">
          <div className="section-toolbar">
            <h2 id="monitors-heading">Monitors <span className="count-badge">{monitors.length}</span></h2>
            <input type="search" aria-label="Filter endpoints" placeholder="Filter endpoints…"
              value={filter} onChange={event => setFilter(event.target.value)} />
          </div>
          {visibleMonitors.length ? <div className="panel monitor-panel table-scroll">
            <table className="monitor-table">
              <thead><tr><th scope="col">Endpoint</th><th scope="col">Status</th>
                <th scope="col">Response</th><th scope="col">Last check</th>
                {workspace.google_uptime_enabled && <th scope="col">Google uptime</th>}
                <th scope="col">Actions</th></tr></thead>
              <tbody>{visibleMonitors.map(m => <tr key={m.id}>
                <th scope="row"><span>{m.name}</span><small title={m.url}>{m.url}</small></th>
                <td><strong className={`state ${m.state === 'down' ? 'failed' : m.state}`}>{states[m.state]}</strong></td>
                <td className={m.state === "down" ? "failed" : undefined}>{m.checked_at ? <>{m.error ?? 'HTTP ' + m.http_code}<small>{m.latency} ms</small></> : '—'}</td>
                <td>{m.checked_at ? <time dateTime={new Date(m.checked_at).toISOString()}>
                  {new Date(m.checked_at).toLocaleTimeString()}</time> : '—'}</td>
                {workspace.google_uptime_enabled && <td><GoogleMonitorReadings reading={m.google_uptime} /></td>}
                <td><button className="remove-monitor" type="button" disabled={busy} onClick={() => removeMonitor(m)}
                  aria-label={`Remove ${m.name}`}>Remove</button></td>
              </tr>)}</tbody>
            </table>
          </div> : <p className="panel empty-state">{monitors.length ? "No endpoints match your filter." : "Add a health endpoint to start monitoring."}</p>}
        </section>
      <dialog ref={monitorDialog} aria-labelledby="add-monitor-heading"
        onClose={() => setError('')}>
        <h2 id="add-monitor-heading">Add an HTTPS monitor</h2>
        {error && <p className="form-error" role="alert">{error}</p>}
        <form onSubmit={event => submit(event, 'monitors')}>
          <label>Name<input name="name" maxLength={80} required placeholder="Public API" /></label>
          <label>Health endpoint<input name="url" type="url" maxLength={1024} required
            placeholder="https://api.yoursite.com/health" /></label>
          <div className="actions dialog-actions">
            <button type="button" disabled={busy} onClick={() => monitorDialog.current?.close()}>Cancel</button>
            <button className="primary" disabled={busy}>Add monitor</button>
          </div>
        </form>
      </dialog>
      <section className="incident-section incident-panel" aria-labelledby="incident-heading"><div className="section-toolbar"><h2 id="incident-heading">Incident history <span className="count-badge incident-count">{openCount} open</span></h2></div><div className="panel monitor-list">
        {incidents.map(i => <article key={i.id}><div className="monitor-heading">
            <h3>{i.name}</h3>
            <strong className={`state ${i.closed_at ? 'healthy' : 'failed'}`}>{i.closed_at ? 'Recovered' : 'Open'} · {i.evidence}</strong>
          </div>
          <p>Opened {new Date(i.opened_at).toLocaleString()}{i.closed_at && ' · Recovered ' + new Date(i.closed_at).toLocaleString()}</p>
          <IncidentDiagnosis key={i.closed_at ?? 'open'} id={i.id} />
        </article>)}
        {!incidents.length && <p className="empty-state">No incidents recorded.</p>}
      </div></section>
  </DashboardShell>;
}
