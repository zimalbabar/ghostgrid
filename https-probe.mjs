import { resolve4 } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

const reserved = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) reserved.addSubnet(network, prefix);

export function parseMonitorUrl(value) {
  if (typeof value !== 'string' || value.length > 1024) throw new Error('Enter a valid HTTPS URL.');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !url.hostname.includes('.') || isIP(url.hostname) ||
      /\.(localhost|local|internal|test|invalid|example)\.?$/i.test(url.hostname)) {
    throw new Error('Use a public HTTPS hostname on port 443.');
  }
  return url;
}

export async function probeUrl(value) {
  const start = performance.now();
  const signal = AbortSignal.timeout(5000);
  let code = null;
  let error = null;
  try {
    const url = parseMonitorUrl(value);
    const addresses = await Promise.race([
      resolve4(url.hostname),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    ]);
    if (!addresses.length || addresses.some(address => reserved.check(address))) {
      throw new Error('DNS resolved to an unsupported address.');
    }
    // Connect to the vetted address while retaining the original TLS hostname.
    code = await new Promise((resolve, reject) => {
      const outgoing = request(url, {
        family: 4, autoSelectFamily: false, agent: false, signal,
        lookup: (_hostname, _options, callback) => callback(null, addresses[0], 4),
        headers: { 'User-Agent': 'GhostGrid-Monitor/1.0' },
      }, response => {
        resolve(response.statusCode);
        response.destroy();
      });
      outgoing.on('error', reject);
      outgoing.end();
    });
  } catch (failure) {
    error = signal.aborted ? 'Probe timed out' : 'DNS, connection, or TLS check failed';
  }
  return { ok: code >= 200 && code < 300, code, error, latency: Math.round(performance.now() - start) };
}
