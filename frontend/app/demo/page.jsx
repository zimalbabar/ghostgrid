'use client';

import { useEffect, useState } from 'react';
import DashboardShell from '../../components/dashboard-shell';
import GoogleUptime from '../../components/google-uptime';

export default function Demo() {
  const [snapshot, setSnapshot] = useState({ services: [] });
  const { services, login, diagnosis, incident, dependencies = {} } = snapshot;
  const [explanation, setExplanation] = useState(null);
  const [explaining, setExplaining] = useState(false);

  async function explain() {
    setExplaining(true);
    try {
      const response = await fetch('/api/demo/diagnosis', { method: 'POST', headers: { 'X-GhostGrid-Demo': '1' } });
      if (!response.ok) throw new Error();
      setExplanation({ ...await response.json(), incidentId: incident.id });
    } catch {
      setExplanation({ text: 'AI diagnosis is unavailable. Check the observed evidence above.', incidentId: incident.id });
    } finally {
      setExplaining(false);
    }
  }
  const [statusError, setStatusError] = useState('');
  const [controlError, setControlError] = useState('');
  const [requested, setRequested] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    let timer;
    async function poll() {
      try {
        const response = await fetch('/api/status', { cache: 'no-store' });
        if (!response.ok) throw new Error('Demo monitor unavailable.');
        const snapshot = await response.json();
        if (active) {
          setSnapshot(snapshot);
          setStatusError('');
        }
      } catch (error) {
        if (active) setStatusError(error.message);
      } finally {
        if (active) timer = setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  async function control(method, target) {
    setBusy(true);
    setControlError('');
    try {
      const response = await fetch('/api/demo/fault/auth', { method, headers: { 'X-GhostGrid-Demo': '1' } });
      if (!response.ok) throw new Error('Could not update Authentication.');
      setSnapshot(await response.json());
      setRequested(target);
    } catch (error) {
      setControlError(error.message);
    } finally {
      setBusy(false);
    }
  }

  const gateway = services.find(service => service.id === 'gateway');
  const auth = services.find(service => service.id === 'auth');
  const overall = services.some(service => ['Failed', 'Degraded'].includes(service.status)) ? 'Degraded'
    : services.length && services.every(service => service.status === 'Healthy') ? 'Operational' : 'Checking…';

  return <DashboardShell page="simulator">
    <div className="simulator-page">
    <section className="intro page-heading">
      <div><h1>Infrastructure simulator</h1><p>See how an authentication outage affects student login.</p></div>
      <div className="actions simulator-actions">
        <button disabled={busy} onClick={() => control('DELETE', 'Healthy')}>Restore service</button>
        <button className="primary" disabled={busy} onClick={() => control('POST', 'Failed')}>Fail Authentication</button>
      </div>
    </section>
    {(statusError || controlError || requested) && <p role="status" className="simulator-feedback">
      {statusError || controlError || (auth?.status === requested
        ? 'Authentication status confirmed: ' + requested.toLowerCase() : 'Waiting for the monitor to confirm the change…')}
    </p>}
    <section className="overview demo-summary" aria-label="Demo status">
      <div><span>Gateway reachability</span><strong className={gateway?.status === 'Healthy' ? 'healthy' : gateway?.status === 'Failed' ? 'failed' : undefined}>{gateway?.status === 'Healthy' ? 'Reachable'
        : gateway?.status === 'Failed' ? 'Unreachable' : 'Checking…'}</strong></div>
      <div><span>Service health</span><strong className={overall === "Degraded" ? "degraded" : overall === "Operational" ? "healthy" : undefined}>{overall}</strong></div>
    </section>
    <section aria-labelledby="service-checks">
      <div className="section-toolbar"><h2 id="service-checks">Service checks</h2></div>
      {services.length ? <div className="services">{services.map(service => <article key={service.id}>
        <h3>{service.name}</h3>
        <strong className={`state ${service.status.toLowerCase()}`}>{service.status}</strong>
        <small>{service.code ? 'HTTP ' + service.code : 'No HTTP response'} · {service.latencyMs} ms</small>
      </article>)}</div> : <p className="panel" role="status">{statusError ? 'Service checks unavailable.' : 'Waiting for service checks…'}</p>}
    </section>
    {login && <div className="simulator-details">
      <section className="panel simulator-trace" aria-labelledby="login-trace">
        <div className="section-toolbar">
          <h2 id="login-trace">Synthetic student login</h2>
          <strong className={`state ${login.code === 200 ? 'healthy' : 'failed'}`}>{login.code === 200 ? 'Passed' : 'Failed'}</strong>
        </div>
        <ol className="trace-steps" aria-label="Login request path">
          {['Learning Portal', 'API Gateway', 'Authentication'].map(name => <li key={name}>{name}</li>)}
        </ol>
        <p className="simulator-reading">{login.code ? 'HTTP ' + login.code : 'No HTTP response'} · {login.latencyMs} ms</p>
      </section>
      <section className="panel simulator-diagnosis" aria-labelledby="simulator-diagnosis">
        <div className="section-toolbar">
          <h2 id="simulator-diagnosis">Incident diagnosis</h2>
          {incident && <strong className={`state ${incident.recoveredAt ? 'healthy' : 'failed'}`}>
            {incident.recoveredAt ? 'Recovered' : 'Open'}
          </strong>}
        </div>
        <p>{diagnosis}</p>
        {incident && <p className="simulator-reading">Incident {incident.id.slice(0, 8)}</p>}
        {incident && !incident.recoveredAt && <div className="diagnosis">
          <button disabled={explaining} onClick={explain}>
            <span className="explain-icon" aria-hidden="true">✧</span> {explaining ? 'Explaining…' : 'Explain incident'}
          </button>
          {explanation?.incidentId === incident.id &&
            <p role="status">{explanation.source === 'vertex' ? 'Gemini on Vertex AI · ' : ''}{explanation.text}</p>}
        </div>}
      </section>
    </div>}
    {Object.keys(dependencies).length > 0 && <section className="panel">
      <h2>Service dependencies</h2>
      <dl className="dependency-list">
        {Object.entries(dependencies).map(([service, deps]) => <div key={service}>
          <dt>{services.find(item => item.id === service)?.name}</dt>
          <dd>{deps.map(dep => services.find(item => item.id === dep)?.name).join(', ')}</dd>
        </div>)}
      </dl>
    </section>}
    <GoogleUptime />
    </div>
  </DashboardShell>;
}
