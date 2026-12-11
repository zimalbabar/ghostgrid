import { createServer } from 'node:http';
import { services } from './topology.mjs';

export function startSimulator() {
  let authUnavailable = false;
  return createServer((request, response) => {
    const { method, url } = request;
    if (url === '/fault/auth' && ['POST', 'DELETE'].includes(method)) {
      authUnavailable = method === 'POST';
      response.writeHead(204).end();
      return;
    }
    const service = services.find(({ id }) => url === '/health/' + id);
    if (method !== 'GET' || !service) {
      response.writeHead(404).end();
      return;
    }
    const available = service.id !== 'auth' || !authUnavailable;
    response.writeHead(available ? 200 : 503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ service: service.id, available }));
  }).listen(0, '127.0.0.1');
}
