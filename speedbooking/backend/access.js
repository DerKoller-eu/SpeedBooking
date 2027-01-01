// Access from outside Home Assistant: a password, a signed cookie and a brake on guessing.
// Only used on the second port. The Ingress port never gets here, see server.js.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import express from 'express';

export const MIN_PASSWORD = 12;
const DAYS = 30, DEVICE_DAYS = 365, MINUTE = 60000;
const COOKIE = 'speedbooking', DEVICE = 'speedbooking-device';
// What the login page itself needs; it is in the public repository anyway
const PUBLIC = new Set(['/style.css', '/fonts/inter-latin.woff2', '/fonts/space-grotesk-latin.woff2']);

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

// Logins that were ended before their time: id -> expiry. Also on disk, so that a restart does not bring them back.
// Opened while the app still has root rights; the open file stays writable afterwards.
export function openLogouts(file, now = Date.now) {
  const ended = new Map();
  let fd = null;
  try {
    for (const line of fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : []) {
      const m = /^(\d{1,16}) ([\w-]{22})$/.exec(line);
      if (m && Number(m[1]) > now()) ended.set(m[2], Number(m[1]));
    }
    // Written anew at every start, without the expired ones
    fs.writeFileSync(`${file}.tmp`, [...ended].map(([id, until]) => `${until} ${id}\n`).join(''), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    fd = fs.openSync(file, 'a');
  } catch (err) { console.warn(`Logouts only last until the next restart, they cannot be saved (${err.code})`); }
  return {
    has: id => ended.has(id),
    add(id, until) {
      for (const [k, t] of ended) if (t < now()) ended.delete(k);
      ended.set(id, until);
      if (fd === null) return;
      try { fs.writeSync(fd, `${until} ${id}\n`); fs.fdatasyncSync(fd); } catch (err) { console.warn(`A logout could not be saved (${err.code})`); }
    }
  };
}

// The addresses of the tunnel app, by its host name in Home Assistant's network. They can change when it
// restarts, so they are only remembered for a moment. Unknown name = no addresses, then nobody is believed.
export function createTunnel(host, { lookup = dns.lookup, ttl = 15000, now = Date.now } = {}) {
  let known = null, until = 0;
  return () => {
    if (!known || now() >= until) {
      until = now() + ttl;
      known = lookup(host, { all: true }).then(list => list.map(a => a.address), () => []);
    }
    return known;
  };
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
  let all = [], allKnown = [];
  const recent = list => list.filter(t => t > now() - window);
  const wait = (list, max) => (list.length < max ? 0 : Math.ceil((list[list.length - max] + window - now()) / MINUTE));
  return {
    // Minutes until the next try, 0 = allowed
    // Known devices have an overall limit of their own, so a flood of guesses cannot lock their owner out
    blocked(key, known = false) {
      all = recent(all);
      allKnown = recent(allKnown);
      return Math.max(wait(recent(clients.get(key) ?? []), perClient), wait(known ? allKnown : all, overall));
    },
    failed(key, known = false) {
      if (known) allKnown = [...recent(allKnown), now()];
      else all = [...recent(all), now()];
      for (const [k, list] of clients) if (!recent(list).length) clients.delete(k);
      clients.set(key, [...recent(clients.get(key) ?? []), now()]);
    },
    succeeded(key) { clients.delete(key); }
  };
}

export function createAccess({ password, secret, logouts, loginPage, appNetwork = [], tunnel = async () => [], brake = createBrake(), now = Date.now }) {
  // Part of the key is the password: changing it logs everyone out
  const key = createHmac('sha256', secret).update(password).digest();
  const sign = text => createHmac('sha256', key).update(text).digest('base64url');
  // Marks a browser that has logged in before. It opens nothing, it only gets its own count of wrong
  // passwords. A new password ends the marks too: who only knows the old one must not get extra guesses.
  const deviceKey = createHmac('sha256', key).update('speedbooking device mark').digest();
  const signDevice = text => createHmac('sha256', deviceKey).update(text).digest('base64url');
  const markDevice = id => {
    const text = `${now() + DEVICE_DAYS * 24 * 60 * MINUTE}.${id}`;
    return `${text}.${signDevice(text)}`;
  };

  const issue = () => {
    const text = `${now() + DAYS * 24 * 60 * MINUTE}.${randomBytes(16).toString('base64url')}`;
    return `${text}.${sign(text)}`;
  };
  // The token's id and expiry, or null
  function verify(token) {
    const m = /^(\d{1,16})\.([\w-]{22})\.([\w-]{43})$/.exec(token ?? '');
    if (!m || !same(m[3], sign(`${m[1]}.${m[2]}`)) || Number(m[1]) < now() || logouts.has(m[2])) return null;
    return { until: Number(m[1]), id: m[2] };
  }

  const peerOf = req => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const fromApp = req => appNetwork.some(p => peerOf(req) === p || (p.endsWith('.') && peerOf(req).startsWith(p)));
  // Cloudflare names the visitor in a header. Anyone can write that header, so it only counts from the
  // tunnel app itself. Any other app would get unlimited names and could lock everybody else out.
  async function clientOf(req) {
    const peer = peerOf(req), named = req.headers['cf-connecting-ip'];
    const believed = typeof named === 'string' && net.isIP(named) && fromApp(req) && (await tunnel()).includes(peer);
    return clientKey(believed ? named : peer);
  }
  // Forging this only changes the forger's own cookie
  const isHttps = req => req.headers['x-forwarded-proto'] === 'https';
  const cookieName = (req, name) => (isHttps(req) ? `__Host-${name}` : name);
  const cookieOf = (req, which) => {
    const name = `${cookieName(req, which)}=`;
    return (req.headers.cookie ?? '').split(';').map(c => c.trim()).find(c => c.startsWith(name))?.slice(name.length);
  };
  // The id of a browser with a valid mark, or null
  const deviceOf = req => {
    const m = /^(\d{1,16})\.([\w-]{22})\.([\w-]{43})$/.exec(cookieOf(req, DEVICE) ?? '');
    return m && same(m[3], signDevice(`${m[1]}.${m[2]}`)) && Number(m[1]) > now() ? m[2] : null;
  };
  const setCookie = (req, res, which, value, maxAge) => res.append('Set-Cookie',
    `${cookieName(req, which)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`);

  const page = (res, status, message = '') => res.status(status).type('html')
    .send(loginPage.replace('{{message}}', message ? `<p class="problem" role="alert">${message}</p>` : ''));

  const router = express.Router({ caseSensitive: true, strict: true });
  router.use((req, res, next) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow' });
    // Through a tunnel the password must never travel unencrypted. Holds for every app, as it only forbids.
    if (fromApp(req) && req.headers['x-forwarded-proto'] === 'http') {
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

  router.post('/login', express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 5 }), async (req, res) => {
    const device = deviceOf(req), known = !!device;
    const client = known ? `device ${device}` : await clientOf(req);
    // No await from here on, otherwise parallel guesses would slip through
    const minutes = brake.blocked(client, known);
    if (minutes) {
      res.set('Retry-After', String(minutes * 60));
      return page(res, 429, `Zu viele Fehlversuche. Versuche es in ${minutes} Min. noch einmal.`);
    }
    const given = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!same(given, password)) {
      brake.failed(client, known);
      console.warn('External access: wrong password');
      return page(res, 401, 'Das Passwort stimmt nicht.');
    }
    brake.succeeded(client);
    const id = device ?? randomBytes(16).toString('base64url');
    setCookie(req, res, COOKIE, issue(), DAYS * 24 * 60 * 60);
    setCookie(req, res, DEVICE, markDevice(id), DEVICE_DAYS * 24 * 60 * 60);
    res.redirect(303, '/');
  });

  router.use((req, res, next) => {
    const session = verify(cookieOf(req, COOKIE));
    if (session) {
      if (req.method === 'POST' && req.path === '/logout') {
        logouts.add(session.id, session.until);
        setCookie(req, res, COOKIE, '', 0);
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
