import express from 'express';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, readTrip, InputError } from './input.js';
import { createSources, CancelledError, SourceError } from './sources.js';
import { planTrip } from './planner.js';
import { MIN_PASSWORD, createAccess, createTunnel, loadSecret, openLogouts } from './access.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.join(root, 'frontend');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

const version = fs.readFileSync(path.join(root, 'config.yaml'), 'utf8').match(/^version:\s*["']?([^"'\s]+)/m)?.[1] ?? 'dev';
const airports = readJson(path.join(root, 'backend/data/airports.json'));
const optionsFile = process.env.OPTIONS_FILE ?? '/data/options.json';
const { serpapiKey, planner, password, tunnelApp } = readConfig(fs.existsSync(optionsFile) ? readJson(optionsFile) : {});
const urls = Object.fromEntries(Object.entries({
  transitous: process.env.TRANSITOUS_URL, osrm: process.env.OSRM_URL, serpapi: process.env.SERPAPI_URL
}).filter(([, v]) => v));
const src = createSources({ version, serpapiKey, urls });

// Access from outside: off without a password, refused if it is too easy to guess
const external = !password ? 'off' : password.length < MIN_PASSWORD ? 'short' : 'on';

// The app itself, the same behind both entrances
const app = express.Router();

function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  });
  next();
}

// Caps the load on the free services, also if a page or script runs wild
function limit(max, windowMs) {
  let count = 0, until = 0;
  return (req, res, next) => {
    if (Date.now() > until) { count = 0; until = Date.now() + windowMs; }
    if (++count > max) return res.status(429).json({ error: 'Zu viele Anfragen. Bitte warte eine Minute.' });
    next();
  };
}

app.get('/api/info', (req, res) => res.json({ version, flights: !!src.flights, external, viaPassword: req.app === outside }));

// Shows which outside service answers. Needs no input and reveals neither key nor searches.
app.post('/api/check', limit(3, 60000), express.json({ limit: '1kb' }), async (req, res) => {
  // Reading a JSON body keeps other websites from triggering it, see /api/plan
  if (!req.is('application/json')) return res.status(400).json({ error: 'Ungültige Anfrage' });
  const services = await src.check();
  for (const s of services) if (s.ok === false) console.warn(`Check ${s.name}: ${s.message}`);
  res.json({ version, services });
});

app.get('/api/places', limit(120, 60000), async (req, res) => {
  const text = typeof req.query.text === 'string' ? req.query.text.trim() : '';
  if (text.length < 3 || text.length > 200) return res.json([]);
  res.json(await src.geocode(text));
});

// Running searches by the random name the page gave them, so that only that page can cancel them
const searches = new Map();
const searchName = v => (typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) ? v : null);
app.post('/api/cancel', limit(60, 60000), express.json({ limit: '1kb' }), (req, res) => {
  searches.get(searchName(req.body?.search))?.abort();
  res.status(204).end();
});

app.post('/api/plan', limit(6, 60000), express.json({ limit: '10kb' }), async (req, res) => {
  const trip = readTrip(req.body), name = searchName(req.body.search), stop = new AbortController();
  if (name) searches.set(name, stop);
  // Page closed or cancelled. Home Assistant's proxies may not pass that on, hence also /api/cancel.
  res.on('close', () => { if (!res.writableEnded) stop.abort(); });
  let result;
  try { result = await planTrip(trip, src.forSearch(stop.signal), airports, planner); } finally {
    if (searches.get(name) === stop) searches.delete(name);
  }
  const { costs, ...plan } = result;
  const id = randomUUID();
  plans.set(id, { costs });
  setTimeout(() => plans.delete(id), PLAN_AGE).unref();
  while (plans.size > 50) plans.delete(plans.keys().next().value);
  res.json({ id, ...plan });
});

// The costs of a plan from above, only when somebody wants to see them. Each plan is calculated once.
const PLAN_AGE = 6 * 3600000, plans = new Map();
app.post('/api/costs', limit(20, 60000), express.json({ limit: '1kb' }), async (req, res) => {
  const plan = plans.get(req.body?.id);
  if (!plan) return res.status(404).json({ error: 'Diese Suche ist nicht mehr gespeichert. Bitte suche noch einmal.' });
  plan.answer ??= plan.costs();
  const forget = () => { plan.answer = null; };
  try {
    const answer = await plan.answer;
    if (answer.hotel?.reason === 'failed') forget(); // worth another try
    res.json(answer);
  } catch (err) { forget(); throw err; }
});

const page = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8').replaceAll('{{version}}', encodeURIComponent(version));
app.get('/', (req, res) => res.type('html').send(page));
app.get('/login.html', (req, res) => res.redirect(303, './'));
app.use(express.static(frontend, { index: false, cacheControl: false }));
app.use((req, res) => res.status(404).json({ error: 'Nicht gefunden' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof InputError) return res.status(400).json({ error: err.message });
  if (err instanceof CancelledError) return res.status(409).json({ error: 'Suche abgebrochen.' });
  if (err instanceof SourceError) {
    console.warn(`${err.source}: ${err.message}`);
    return res.status(502).json({ error: `${err.source} ${err.message}. Bitte versuche es später noch einmal.` });
  }
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Ungültige Anfrage' });
  console.error('Unexpected error:', err);
  res.status(500).json({ error: 'In der App ist ein Fehler aufgetreten. Details stehen im Protokoll.' });
});

// Without the proxy check only this computer may connect
// Entrance 1, Home Assistant Ingress: only the Ingress proxy may connect (set in run.sh). It has already
// checked the login; other containers in the same network have not. Unset = local development, see `host`.
const allowed = (process.env.ALLOWED_PROXY_IPS ?? '').split(',').map(s => s.trim()).filter(Boolean);
const inside = entrance();
inside.use((req, res, next) => {
  // The socket address, because X-Forwarded-For can be forged
  const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (!allowed.length || allowed.includes(remote)) return next();
  res.status(403).json({ error: 'Zugriff nur über Home Assistant.' });
});
inside.use(app);

// Entrance 2, its own port with a password. Without a valid password nothing listens there.
const outside = entrance();
if (external === 'on') {
  const tunnel = createTunnel(tunnelApp);
  const secretFile = process.env.SECRET_FILE ?? '/data/session-secret';
  outside.use((req, res, next) => { res.set('X-Frame-Options', 'DENY'); next(); });
  outside.use(createAccess({
    password,
    secret: loadSecret(secretFile),
    logouts: openLogouts(path.join(path.dirname(secretFile), 'logged-out')),
    loginPage: fs.readFileSync(path.join(frontend, 'login.html'), 'utf8').replaceAll('{{version}}', encodeURIComponent(version)),
    appNetwork: (process.env.APP_NETWORK ?? '').split(',').map(s => s.trim()).filter(Boolean), tunnel
  }));
  outside.use(app);
  tunnel().then(found => console.log(`Tunnel app ${tunnelApp}: ${found.length ? 'found' : 'not found, all visitors of a tunnel share one limit for wrong passwords'}`));
} else if (external === 'short') {
  console.warn(`External access stays off: the password needs at least ${MIN_PASSWORD} characters`);
}

function entrance() {
  const e = express();
  e.disable('x-powered-by');
  e.use(securityHeaders);
  return e;
}

// Without the proxy check only this computer may connect
const host = allowed.length ? '0.0.0.0' : '127.0.0.1';
const listen = (server, port) => new Promise((resolve, reject) => {
  server.listen(port, host, err => (err ? reject(err) : resolve()));
});
await listen(inside, process.env.PORT ?? 8099);
if (external === 'on') await listen(outside, process.env.EXTERNAL_PORT ?? 28650);
dropRoot();
console.log(`SpeedBooking ${version} is running (flights: ${src.flights ? 'on' : 'no key'}, external access: ${external})`);

// Only root may read the options file. Everything after that runs as an ordinary user.
function dropRoot() {
  const user = process.env.RUN_AS;
  if (!user || process.getuid() !== 0) return;
  process.initgroups(user, user);
  process.setgid(user);
  process.setuid(user);
}
