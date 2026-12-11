'use client';

import { useEffect, useState } from 'react';
import DashboardShell from '../dashboard-shell';
import GoogleUptime from './google-uptime';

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
    <section className="intro page-heading">
      <div><h1>Infrastructure simulator</h1><p>HTTP health checks for five simulated university services.</p></div>
      <div className="actions">
        <button disabled={busy} onClick={() => control('DELETE', 'Healthy')}>Restore service</button>
        <button className="primary" disabled={busy} onClick={() => control('POST', 'Failed')}>Simulate failure</button>
      </div>
    </section>
    {(statusError || controlError || requested) && <p role="status" className="simulator-feedback">
      {statusError || controlError || (auth?.status === requested
        ? 'Authentication status confirmed: ' + requested.toLowerCase() : 'Waiting for the monitor to confirm the change…')}
    </p>}
    <section className="overview demo-summary" aria-label="Demo status">
      <div><span>Gateway reachability</span><strong>{gateway?.status === 'Healthy' ? 'Reachable'
        : gateway?.status === 'Failed' ? 'Unreachable' : 'Checking…'}</strong></div>
      <div><span>Service health</span><strong>{overall}</strong></div>
    </section>
    <div className="services">{services.map(service => <article key={service.id}>
      <h3>{service.name}</h3><strong className={`state ${service.status.toLowerCase()}`}>{service.status}</strong>
      <small>{service.code ? 'HTTP ' + service.code : 'No HTTP response'} · {service.latencyMs} ms</small>
    </article>)}</div>
    {login && <section className="demo-evidence">
      <h2>Synthetic student login</h2>
      <p>Learning Portal → API Gateway → Authentication</p>
      <strong>{login.code === 200 ? 'Passed' : 'Failed'}</strong>
      <p>{login.code ? 'HTTP ' + login.code : 'No HTTP response'} · {login.latencyMs} ms</p>
      <h2>Incident diagnosis</h2>
      <p>{diagnosis}</p>
      {incident && <p>Incident {incident.id.slice(0, 8)} · {incident.recoveredAt ? 'Recovered' : 'Open'}</p>}
      {incident && !incident.recoveredAt && <button disabled={explaining} onClick={explain}>
        {explaining ? 'Explaining…' : 'Explain incident'}
      </button>}
      {incident && !incident.recoveredAt && explanation?.incidentId === incident.id &&
        <p role="status">{explanation.source === 'vertex' ? 'Gemini on Vertex AI · ' : ''}{explanation.text}</p>}
    </section>}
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
  </DashboardShell>;
}
