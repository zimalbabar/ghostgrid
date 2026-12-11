import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { openStore, recordCheck } from './saas-store.mjs';
import { parseMonitorUrl, probeUrl } from './https-probe.mjs';

const derive = promisify(scrypt);
const day = 86_400_000;
const digest = value => createHash('sha256').update(value).digest('hex');

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function startSaas(filename, { secureCookies = false, runWorker = true } = {}) {
  const db = openStore(filename);
  const authAttempts = new Map();
  const cookieFlags = '; Path=/; HttpOnly; SameSite=Strict' + (secureCookies ? '; Secure' : '');
  let working = false;

  const worker = runWorker ? setInterval(async () => {
    if (working) return;
    working = true;
    try {
      const due = db.prepare('SELECT id, url FROM monitors WHERE next_check <= ? ORDER BY next_check LIMIT 8').all(Date.now());
      await Promise.all(due.map(async monitor => {
        const result = await probeUrl(monitor.url);
        recordCheck(db, monitor.id, result, Date.now());
      }));
    } catch (error) {
      console.error('Monitor check failed:', error.message);
    } finally {
      working = false;
    }
  }, 2000) : null;

  async function handle(request, response) {
    const { method, url } = request;
    if (method !== 'GET' && request.headers['x-ghostgrid-app'] !== '1') {
      return json(response, 403, { error: 'Invalid request origin.' });
    }
    const now = Date.now();
    const token = request.headers.cookie?.match(/(?:^|;\s*)gg_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    const session = token && db.prepare(`SELECT a.id, a.email FROM sessions s
      JOIN accounts a ON a.id = s.account_id WHERE s.token = ? AND s.expires_at > ?`).get(digest(token), now);

    if (method === 'POST' && ['/api/app/signup', '/api/app/login'].includes(url)) {
      for (const [key, attempt] of authAttempts) {
        if (attempt.until <= now) authAttempts.delete(key);
      }
      const ip = request.socket.remoteAddress;
      const attempt = authAttempts.get(ip) ?? { count: 0, until: now + 60_000 };
      if (attempt.count++ >= 15) return json(response, 429, { error: 'Try again in a minute.' });
      authAttempts.set(ip, attempt);
      const body = await readBody(request);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = body.password;
      if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254 ||
          typeof password !== 'string' || password.length < 12 || password.length > 128) {
        return json(response, 400, { error: 'Enter an email and a password of 12 to 128 characters.' });
      }
      let account = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
      if (url.endsWith('/signup')) {
        const salt = randomBytes(16).toString('hex');
        const hash = await derive(password, salt, 64);
        const id = randomUUID();
        const created = db.prepare('INSERT OR IGNORE INTO accounts VALUES (?, ?, ?)')
          .run(id, email, salt + ':' + hash.toString('hex'));
        if (!created.changes) return json(response, 409, { error: 'An account already uses this email.' });
        account = { id, email };
      } else {
        const [salt, hash] = account?.password.split(':') ?? ['ghostgrid-login', '00'.repeat(64)];
        const candidate = await derive(password, salt, 64);
        if (!timingSafeEqual(candidate, Buffer.from(hash, 'hex')) || !account) {
          return json(response, 401, { error: 'Invalid email or password.' });
        }
      }
      const newToken = randomBytes(32).toString('hex');
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(newToken), account.id, now + 7 * day);
      response.setHeader('Set-Cookie', 'gg_session=' + newToken + cookieFlags + '; Max-Age=604800');
      return json(response, 200, { email: account.email });
    }

    if (!session) return json(response, 401, { error: 'Sign in to continue.' });
    if (method === 'POST' && url === '/api/app/logout') {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(digest(token));
      response.setHeader('Set-Cookie', 'gg_session=' + cookieFlags + '; Max-Age=0');
      return json(response, 200, {});
    }
    if (method === 'GET' && url === '/api/app/workspace') {
      const monitors = db.prepare(`SELECT id, name, url, state, checked_at, http_code, latency, error
        FROM monitors WHERE account_id = ? ORDER BY created_at`).all(session.id);
      const incidents = db.prepare(`SELECT i.id, m.name, i.opened_at, i.closed_at, i.evidence FROM incidents i
        JOIN monitors m ON m.id = i.monitor_id WHERE m.account_id = ?
        ORDER BY i.opened_at DESC LIMIT 50`).all(session.id);
      return json(response, 200, { email: session.email, monitors, incidents });
    }
    if (method === 'POST' && url === '/api/app/monitors') {
      const body = await readBody(request);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80) return json(response, 400, { error: 'Enter a monitor name of up to 80 characters.' });
      let target;
      try { target = parseMonitorUrl(body.url); }
      catch { return json(response, 400, { error: 'Enter a public HTTPS hostname on port 443.' }); }
      const { count } = db.prepare('SELECT COUNT(*) AS count FROM monitors WHERE account_id = ?').get(session.id);
      if (count >= 5) return json(response, 409, { error: 'This workspace supports five monitors.' });
      const id = randomUUID();
      db.prepare('INSERT INTO monitors(id, account_id, name, url, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, session.id, name, target.href, now);
      return json(response, 201, { id });
    }
    const monitorId = url.match(/^\/api\/app\/monitors\/([a-f0-9-]+)$/)?.[1];
    if (method === 'DELETE' && monitorId) {
      const deleted = db.prepare('DELETE FROM monitors WHERE id = ? AND account_id = ?').run(monitorId, session.id);
      return json(response, deleted.changes ? 200 : 404, deleted.changes ? {} : { error: 'Monitor not found.' });
    }
    return json(response, 404, { error: 'Page not found.' });
  }

  return {
    handle,
    stop() { clearInterval(worker); db.close(); },
  };
}
