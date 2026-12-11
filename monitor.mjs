import { services } from './topology.mjs';

const intervalMs = 2000;
const confirmationCount = 2;

export function startMonitor(origin) {
  const observations = new Map();
  let snapshot = { checkedAt: null, services: services.map(service => ({ ...service, status: 'unknown' })) };

  async function probe(service) {
    const start = performance.now();
    let code = null;
    let error = null;
    let ok = false;
    try {
      const response = await fetch(origin + '/health/' + service.id, {
        signal: AbortSignal.timeout(1200),
      });
      code = response.status;
      ok = response.ok;
      await response.arrayBuffer();
    } catch (failure) {
      ok = false;
      error = failure.name === 'TimeoutError' ? 'Probe timed out' : 'Connection failed';
    }
    const previous = observations.get(service.id);
    const count = previous?.ok === ok ? previous.count + 1 : 1;
    const state = count >= confirmationCount
      ? (ok ? 'healthy' : 'failed')
      : (previous?.state ?? 'unknown');
    const result = { ok, count, state, code, error, latency: Math.round(performance.now() - start) };
    observations.set(service.id, result);
    return { ...service, status: state, probe: result };
  }

  async function tick() {
    const results = await Promise.all(services.map(probe));
    snapshot = { checkedAt: new Date().toISOString(), services: results };
    setTimeout(tick, intervalMs);
  }

  void tick();
  return () => snapshot;
}
