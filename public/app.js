const element = id => document.getElementById(id);
const fail = element('fail');
const restore = element('restore');
let requestedState;
let requestPending = false;

function setIndicator(id, label, style) {
  const indicator = element(id);
  indicator.textContent = label;
  indicator.className = style;
}

function showSnapshot(snapshot) {
  const { services, checkedAt } = snapshot;
  const gateway = services.find(service => service.id === 'gateway');
  const auth = services.find(service => service.id === 'auth');
  const failedCount = services.filter(service => service.status === 'failed').length;
  const allHealthy = services.every(service => service.status === 'healthy');
  const gatewayLabel = { healthy: 'Reachable', failed: 'Unreachable', unknown: 'Checking…' };
  setIndicator('gateway', gatewayLabel[gateway.status], gateway.status);
  setIndicator('overall', failedCount ? 'Degraded' : allHealthy ? 'Operational' : 'Checking…',
    failedCount ? 'failed' : allHealthy ? 'healthy' : '');
  element('time').textContent = checkedAt ? new Date(checkedAt).toLocaleTimeString() : '—';

  element('services').replaceChildren(...services.map(service => {
    const card = document.createElement('article');
    const title = document.createElement('h3');
    const description = document.createElement('p');
    const status = document.createElement('strong');
    const probe = document.createElement('small');
    title.textContent = service.name;
    description.textContent = service.description;
    status.textContent = { healthy: 'Healthy', failed: 'Failed', unknown: 'Checking…' }[service.status];
    status.className = service.status;
    if (service.probe) {
      const { error, code, latency } = service.probe;
      probe.textContent = (error || 'HTTP ' + code) + ' · ' + latency + ' ms';
    }
    card.append(title, description, status, probe);
    return card;
  }));

  if (!element('dependencies').childElementCount) {
    const names = new Map(services.map(service => [service.id, service.name]));
    const links = services.filter(service => service.dependencies.length).map(service => {
      const item = document.createElement('li');
      item.textContent = service.name + ' depends on ' + service.dependencies.map(id => names.get(id)).join(' and ');
      return item;
    });
    element('dependencies').replaceChildren(...links);
  }

  if (!requestPending && requestedState && auth.status === requestedState) {
    element('feedback').textContent = requestedState === 'failed'
      ? 'Authentication failure confirmed.' : 'Authentication recovery confirmed.';
    requestedState = undefined;
  }
}

async function poll() {
  try {
    const response = await fetch('/api/status');
    if (!response.ok) throw new Error('Status unavailable');
    showSnapshot(await response.json());
  } catch {
    setIndicator('overall', 'Monitor unavailable', 'failed');
    setIndicator('gateway', 'Unknown', '');
  } finally {
    setTimeout(poll, 1000);
  }
}

async function setFault(method, state) {
  requestPending = true;
  fail.disabled = restore.disabled = true;
  try {
    const response = await fetch('/api/demo/fault/auth', {
      method,
      headers: { 'X-GhostGrid-Demo': '1' },
    });
    if (!response.ok) throw new Error('Control unavailable');
    requestedState = state;
    element('feedback').textContent = 'Waiting for the monitor to confirm the change…';
  } catch {
    requestedState = undefined;
    element('feedback').textContent = 'Could not change the simulation. Try again.';
  } finally {
    requestPending = false;
    fail.disabled = restore.disabled = false;
  }
}

fail.addEventListener('click', () => setFault('POST', 'failed'));
restore.addEventListener('click', () => setFault('DELETE', 'healthy'));
void poll();
