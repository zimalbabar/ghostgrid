const byId = id => document.getElementById(id);
let signingIn = false;
let workspaceVisible = false;
let viewVersion = 0;

function notice(text) {
  byId('message').textContent = text;
  byId('message').hidden = !text;
}

async function api(path, method = 'GET', body) {
  const headers = { 'X-GhostGrid-App': '1' };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/app/' + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'GhostGrid could not complete this request.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function showAccess() {
  workspaceVisible = false;
  viewVersion++;
  byId('workspace').hidden = true;
  byId('sign-out').hidden = true;
  byId('access').hidden = false;
  byId('page-title').textContent = 'Service monitoring';
  byId('subtitle').textContent = 'Track endpoint health and see when a failure started and recovered.';
}

function node(tag, value, style) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (style) element.className = style;
  return element;
}

function render(data) {
  workspaceVisible = true;
  byId('access').hidden = true;
  byId('workspace').hidden = false;
  byId('sign-out').hidden = false;
  byId('page-title').textContent = 'Your monitors';
  byId('subtitle').textContent = data.email;
  byId('total').textContent = data.monitors.length;
  byId('healthy').textContent = data.monitors.filter(monitor => monitor.state === 'healthy').length;
  byId('down').textContent = data.monitors.filter(monitor => monitor.state === 'down').length;

  const monitors = data.monitors.map(monitor => {
    const card = node('article', '');
    const labels = { pending: 'Waiting for confirmation', healthy: 'Healthy', down: 'Down' };
    card.append(node('h3', monitor.name), node('p', monitor.url));
    card.append(node('strong', labels[monitor.state], monitor.state === 'down' ? 'failed' : monitor.state));
    if (monitor.checked_at) {
      const outcome = monitor.error ?? 'HTTP ' + monitor.http_code;
      card.append(node('small', outcome + ' · ' + monitor.latency + ' ms · ' + new Date(monitor.checked_at).toLocaleTimeString()));
    }
    return card;
  });
  byId('monitor-list').replaceChildren(...(monitors.length ? monitors : [node('p', 'Add a health endpoint to start monitoring.')]));

  const incidents = data.incidents.map(incident => {
    const card = node('article', '');
    const opened = new Date(incident.opened_at).toLocaleString();
    const timing = incident.closed_at
      ? 'Opened ' + opened + ' · Recovered ' + new Date(incident.closed_at).toLocaleString()
      : 'Opened ' + opened;
    card.append(node('h3', incident.name), node('p', timing),
      node('strong', (incident.closed_at ? 'Recovered' : 'Open') + ' · ' + incident.evidence,
        incident.closed_at ? 'healthy' : 'failed'));
    return card;
  });
  byId('incident-list').replaceChildren(...(incidents.length ? incidents : [node('p', 'No incidents recorded.')]));
}

async function refresh() {
  const version = viewVersion;
  try {
    const data = await api('workspace');
    if (version === viewVersion) render(data);
  } catch (error) {
    if (version !== viewVersion) return;
    if (error.status === 401) showAccess();
    else notice(error.message);
  }
}

byId('access-switch').onclick = () => {
  signingIn = !signingIn;
  notice('');
  byId('access-title').textContent = signingIn ? 'Sign in' : 'Create your workspace';
  byId('access-submit').textContent = signingIn ? 'Sign in' : 'Create workspace';
  byId('access-switch').textContent = signingIn ? 'Create an account' : 'Use an existing account';
  byId('access-form').elements.password.autocomplete = signingIn ? 'current-password' : 'new-password';
};

function bindForm(id, submit) {
  byId(id).onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = event.submitter;
    button.disabled = true;
    notice('');
    try {
      await submit(Object.fromEntries(new FormData(form)));
      form.reset();
      await refresh();
    } catch (error) {
      notice(error.message);
    } finally {
      button.disabled = false;
    }
  };
}

bindForm('access-form', credentials => api(signingIn ? 'login' : 'signup', 'POST', credentials));
bindForm('monitor-form', monitor => api('monitors', 'POST', monitor));
byId('sign-out').onclick = async () => {
  try {
    await api('logout', 'POST');
    notice('');
    showAccess();
  } catch (error) {
    notice(error.message);
  }
};
void refresh();
setInterval(() => { if (workspaceVisible) void refresh(); }, 5000);
