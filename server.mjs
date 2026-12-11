import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { startSimulator } from './simulator.mjs';
import { startMonitor } from './monitor.mjs';
import { startSaas } from './saas-api.mjs';

const demoEnabled = process.env.GHOSTGRID_DEMO !== '0';
let simulatorOrigin;
let getSnapshot;
if (demoEnabled) {
  const simulator = startSimulator();
  await once(simulator, 'listening');
  simulatorOrigin = 'http://127.0.0.1:' + simulator.address().port;
  getSnapshot = startMonitor(simulatorOrigin);
}
const saas = startSaas(process.env.GHOSTGRID_DB || 'ghostgrid.sqlite', {
  secureCookies: process.env.GHOSTGRID_SECURE_COOKIES === '1',
});
const assets = new Map([
  ['/', ['workspace.html', 'text/html; charset=utf-8']],
  ['/workspace.js', ['workspace.js', 'text/javascript; charset=utf-8']],
  ...(demoEnabled ? [['/demo', ['index.html', 'text/html; charset=utf-8']]] : []),
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);

const server = createServer(async (request, response) => {
  const { url, method } = request;
  response.setHeader('Cache-Control', 'no-store');
  try {
    if (url?.startsWith('/api/app/')) {
      await saas.handle(request, response);
      return;
    }
    if (demoEnabled && url === '/api/status' && method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(getSnapshot()));
      return;
    }
    if (demoEnabled && url === '/api/demo/fault/auth' && ['POST', 'DELETE'].includes(method)) {
      if (request.headers['x-ghostgrid-demo'] !== '1') {
        response.writeHead(403).end();
        return;
      }
      const result = await fetch(simulatorOrigin + '/fault/auth', {
        method,
        signal: AbortSignal.timeout(1200),
      });
      response.writeHead(result.ok ? 204 : 502).end();
      return;
    }
    const asset = assets.get(url);
    if (method === 'GET' && asset) {
      const [name, type] = asset;
      const content = await readFile(new URL('./public/' + name, import.meta.url));
      response.writeHead(200, { 'Content-Type': type }).end(content);
      return;
    }
    response.writeHead(404).end();
  } catch {
    response.writeHead(502).end();
  }
});

const port = Number(process.env.GHOSTGRID_PORT || 3030);
const host = process.env.GHOSTGRID_HOST || '127.0.0.1';
server.listen(port, host, () => {
  console.log('GhostGrid is ready at http://127.0.0.1:' + server.address().port);
});
