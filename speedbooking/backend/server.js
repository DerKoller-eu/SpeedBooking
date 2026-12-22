import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, readTrip, InputError } from './input.js';
import { createSources, SourceError } from './sources.js';
import { planTrip } from './planner.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.join(root, 'frontend');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

const version = fs.readFileSync(path.join(root, 'config.yaml'), 'utf8').match(/^version:\s*["']?([^"'\s]+)/m)?.[1] ?? 'dev';
const airports = readJson(path.join(root, 'backend/data/airports.json'));
const optionsFile = process.env.OPTIONS_FILE ?? '/data/options.json';
const { serpapiKey, planner } = readConfig(fs.existsSync(optionsFile) ? readJson(optionsFile) : {});
const urls = Object.fromEntries(Object.entries({
  transitous: process.env.TRANSITOUS_URL, osrm: process.env.OSRM_URL, serpapi: process.env.SERPAPI_URL
}).filter(([, v]) => v));
const src = createSources({ version, serpapiKey, urls });

const app = express();
app.disable('x-powered-by');

// Only the Home Assistant Ingress proxy may connect (set in run.sh). It has already checked the login;
// other containers in the same network have not. Unset = local development, see app.listen.
const allowed = (process.env.ALLOWED_PROXY_IPS ?? '').split(',').map(s => s.trim()).filter(Boolean);
app.use((req, res, next) => {
  // The socket address, because X-Forwarded-For can be forged
  const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (!allowed.length || allowed.includes(remote)) return next();
  res.status(403).json({ error: 'Zugriff nur über Home Assistant.' });
});

app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  });
  next();
});

// Caps the load on the free services, also if a page or script runs wild
function limit(max, windowMs) {
  let count = 0, until = 0;
  return (req, res, next) => {
    if (Date.now() > until) { count = 0; until = Date.now() + windowMs; }
    if (++count > max) return res.status(429).json({ error: 'Zu viele Anfragen. Bitte warte eine Minute.' });
    next();
  };
}

app.get('/api/info', (req, res) => res.json({ version, flights: !!src.flights }));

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

app.post('/api/plan', limit(6, 60000), express.json({ limit: '10kb' }), async (req, res) => {
  res.json(await planTrip(readTrip(req.body), src, airports, planner));
});

const page = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8').replaceAll('{{version}}', encodeURIComponent(version));
app.get('/', (req, res) => res.type('html').send(page));
app.use(express.static(frontend, { index: false, cacheControl: false }));
app.use((req, res) => res.status(404).json({ error: 'Nicht gefunden' }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof InputError) return res.status(400).json({ error: err.message });
  if (err instanceof SourceError) {
    console.warn(`${err.source}: ${err.message}`);
    return res.status(502).json({ error: `${err.source} ${err.message}. Bitte versuche es später noch einmal.` });
  }
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Ungültige Anfrage' });
  console.error('Unexpected error:', err);
  res.status(500).json({ error: 'In der App ist ein Fehler aufgetreten. Details stehen im Protokoll.' });
});

// Without the proxy check only this computer may connect
app.listen(process.env.PORT ?? 8099, allowed.length ? '0.0.0.0' : '127.0.0.1', () => {
  dropRoot();
  console.log(`SpeedBooking ${version} is running (flights: ${src.flights ? 'on' : 'no key'})`);
});

// Only root may read the options file. Everything after that runs as an ordinary user.
function dropRoot() {
  const user = process.env.RUN_AS;
  if (!user || process.getuid() !== 0) return;
  process.initgroups(user, user);
  process.setgid(user);
  process.setuid(user);
}
