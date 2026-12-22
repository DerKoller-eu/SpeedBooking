// Access from outside Home Assistant: a password, a signed cookie and a brake on guessing.
// Only used on the second port. The Ingress port never gets here, see server.js.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import express from 'express';

export const MIN_PASSWORD = 12;
const DAYS = 30, MINUTE = 60000;
const COOKIE = 'speedbooking';
// What the login page itself needs; it is in the public repository anyway
const PUBLIC = new Set(['/style.css', '/fonts/barlow-500.woff2', '/fonts/barlow-700.woff2']);

const sha = s => createHash('sha256').update(s).digest();
const same = (a, b) => timingSafeEqual(sha(a), sha(b));

// Keeps people logged in across restarts. Read while the app still has root rights.
export function loadSecret(file) {
  try {
    const saved = fs.readFileSync(file);
    if (saved.length === 32) return saved;
  } catch { /* first start */ }
  const secret = randomBytes(32);
  try { fs.writeFileSync(file, secret, { mode: 0o600 }); } catch (err) {
    console.warn(`Logins end with the next restart, the secret could not be saved (${err.code})`);
  }
  return secret;
}

// One client: an IPv4 address or an IPv6 /64, because one line owns a whole /64
export function clientKey(ip) {
  const v4 = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  if (net.isIPv4(v4)) return v4;
  if (!net.isIPv6(ip)) return 'unknown';
  const [head, tail] = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1).split('::');
  const groups = head ? head.split(':') : [];
  const rest = tail ? tail.split(':') : [];
  while (tail !== undefined && groups.length + rest.length < 8) groups.push('0');
  return `${[...groups, ...rest].slice(0, 4).join(':')}::/64`;
}

// Counts wrong passwords per client and overall. The overall limit stops guessing from many addresses.
export function createBrake({ perClient = 5, overall = 100, window = 15 * MINUTE, now = Date.now } = {}) {
  const clients = new Map();
  let all = [];
  const recent = list => list.filter(t => t > now() - window);
  const wait = (list, max) => (list.length < max ? 0 : Math.ceil((list[list.length - max] + window - now()) / MINUTE));
  return {
    // Minutes until the next try, 0 = allowed
    blocked(key) {
      all = recent(all);
      return Math.max(wait(recent(clients.get(key) ?? []), perClient), wait(all, overall));
    },
    failed(key) {
      all = [...recent(all), now()];
      for (const [k, list] of clients) if (!recent(list).length) clients.delete(k);
      clients.set(key, [...recent(clients.get(key) ?? []), now()]);
    },
    succeeded(key) { clients.delete(key); }
  };
}

export function createAccess({ password, secret, loginPage, tunnelPeers = [], brake = createBrake(), now = Date.now }) {
  // Part of the key is the password: changing it logs everyone out
  const key = createHmac('sha256', secret).update(password).digest();
  const sign = text => createHmac('sha256', key).update(text).digest('base64url');
  const loggedOut = new Map(); // id -> expiry

  const issue = () => {
    const text = `${now() + DAYS * 24 * 60 * MINUTE}.${randomBytes(16).toString('base64url')}`;
    return `${text}.${sign(text)}`;
  };
  // The token's id and expiry, or null
  function verify(token) {
    const m = /^(\d{1,16})\.([\w-]{22})\.([\w-]{43})$/.exec(token ?? '');
    if (!m || !same(m[3], sign(`${m[1]}.${m[2]}`)) || Number(m[1]) < now() || loggedOut.has(m[2])) return null;
    return { until: Number(m[1]), id: m[2] };
  }

  const peerOf = req => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  // Cloudflare names the visitor in a header. Anyone can write that header, so it only counts
  // from the network in which other Home Assistant apps such as cloudflared live.
  const viaTunnel = req => tunnelPeers.some(p => peerOf(req) === p || (p.endsWith('.') && peerOf(req).startsWith(p)));
  function clientOf(req) {
    const peer = peerOf(req), named = req.headers['cf-connecting-ip'];
    return clientKey(viaTunnel(req) && typeof named === 'string' && net.isIP(named) ? named : peer);
  }
  // Forging this only changes the forger's own cookie
  const isHttps = req => req.headers['x-forwarded-proto'] === 'https';
  const cookieName = req => (isHttps(req) ? `__Host-${COOKIE}` : COOKIE);
  const cookieOf = req => {
    const name = `${cookieName(req)}=`;
    return (req.headers.cookie ?? '').split(';').map(c => c.trim()).find(c => c.startsWith(name))?.slice(name.length);
  };
  const setCookie = (req, res, value, maxAge) => res.set('Set-Cookie',
    `${cookieName(req)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`);

  const page = (res, status, message = '') => res.status(status).type('html')
    .send(loginPage.replace('{{message}}', message ? `<p class="problem" role="alert">${message}</p>` : ''));

  const router = express.Router({ caseSensitive: true, strict: true });
  router.use((req, res, next) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow' });
    // Through the tunnel the password must never travel unencrypted
    if (viaTunnel(req) && req.headers['x-forwarded-proto'] === 'http') {
      const name = /^[a-z0-9.-]+$/i.test(req.headers.host ?? '') ? req.headers.host : null;
      return name && req.method === 'GET' ? res.redirect(308, `https://${name}/`) : res.status(403).json({ error: 'Nur über HTTPS erreichbar' });
    }
    if (isHttps(req)) res.set('Strict-Transport-Security', 'max-age=31536000');
    // Other websites may link here but not send anything
    const site = req.headers['sec-fetch-site'];
    if (!['GET', 'HEAD'].includes(req.method) && site && !['same-origin', 'none'].includes(site)) {
      return res.status(403).json({ error: 'Anfrage von einer fremden Seite abgelehnt' });
    }
    next();
  });

  router.post('/login', express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 5 }), (req, res) => {
    const client = clientOf(req), minutes = brake.blocked(client);
    if (minutes) {
      res.set('Retry-After', String(minutes * 60));
      return page(res, 429, `Zu viele Fehlversuche. Versuche es in ${minutes} Min. noch einmal.`);
    }
    const given = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!same(given, password)) {
      brake.failed(client);
      console.warn('External access: wrong password');
      return page(res, 401, 'Das Passwort stimmt nicht.');
    }
    brake.succeeded(client);
    setCookie(req, res, issue(), DAYS * 24 * 60 * 60);
    res.redirect(303, '/');
  });

  router.use((req, res, next) => {
    const session = verify(cookieOf(req));
    if (session) {
      if (req.method === 'POST' && req.path === '/logout') {
        for (const [id, until] of loggedOut) if (until < now()) loggedOut.delete(id);
        loggedOut.set(session.id, session.until);
        setCookie(req, res, '', 0);
        return res.status(204).end();
      }
      return next();
    }
    const reading = ['GET', 'HEAD'].includes(req.method);
    if (reading && PUBLIC.has(req.path)) return next();
    if (reading && req.path === '/') return page(res, 401);
    if (reading && !req.path.startsWith('/api')) return res.redirect(303, '/');
    res.status(401).json({ error: 'Bitte melde dich neu an.' });
  });
  return router;
}
