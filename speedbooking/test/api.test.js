// The running server: requests, answers and protection
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HAMBURG, GRAZ, inDays, startServer, startServices, trip } from './helpers.js';

const KEY = 'geheimer-test-schluessel';
let services, app;
before(async () => {
  services = await startServices();
  app = await startServer({ env: services.env, options: { serpapi_key: KEY } });
});
after(async () => { await app.stop(); await services.stop(); });
beforeEach(() => { services.requests.length = 0; services.state.fail = null; services.state.places = null; });

test('finds places while typing', async () => {
  const list = await (await app.get('/api/places?text=haupt')).json();
  assert.equal(list[0].name, 'Hauptplatz 1');
  assert.equal(list[0].detail, 'Graz, AT');
  assert.equal(list[0].tz, 'Europe/Vienna');
});

test('plans a trip with car, train and flight', async () => {
  const res = await app.plan(trip());
  assert.equal(res.status, 200);
  const p = await res.json();
  assert.deepEqual([...new Set(p.options.map(o => o.type))].sort(), ['car', 'plane', 'train']);
});

test('services see the app name, only SerpApi sees the key', async () => {
  await app.plan(trip({ to: { ...trip().to, lat: 53.56 } }));
  assert.ok(services.requests.length > 3);
  for (const r of services.requests) {
    assert.match(r.headers['user-agent'], /^SpeedBooking\/\S+ \(\+https:\/\/github\.com\//);
    assert.equal(JSON.stringify(r).includes(KEY), ['/search.json', '/account.json'].includes(r.path), r.path);
  }
});

test('the key never reaches the browser or the log', async () => {
  services.state.fail = 'serpapi';
  const body = await (await app.plan(trip({ start: `${inDays(30)}T13:00`, end: `${inDays(30)}T16:00` }))).text();
  assert.match(body, /lehnt den Schlüssel ab/);
  const pages = await Promise.all(['/', '/api/info', '/app.js'].map(async p => (await app.get(p)).text()));
  for (const text of [body, app.output(), ...pages]) assert.ok(!text.includes(KEY));
});

test('diagnosis names the broken service and keeps the key secret', async () => {
  const good = await (await app.check()).json();
  assert.deepEqual(good.services.map(s => s.ok), [true, true, true, true, true]);
  assert.ok(!services.requests.some(r => r.path === '/search.json'), 'costs no flight search');
  services.state.fail = 'osrm';
  const bad = (await (await app.check()).json()).services;
  assert.deepEqual(bad.filter(s => !s.ok).map(s => [s.name, s.message]), [['Autofahrzeiten', 'Fehler 500: broken']]);
  services.state.fail = 'serpapi';
  const text = await (await app.check()).text();
  assert.match(text, /Fehler 401/);
  assert.ok(!text.includes(KEY) && !app.output().includes(KEY));
  assert.equal((await app.check()).status, 429);
});

test('diagnosis when nothing is reachable', async () => {
  const dead = 'http://127.0.0.1:9';
  const own = await startServer({ env: { TRANSITOUS_URL: dead, OSRM_URL: dead } });
  try {
    const r = (await (await own.check()).json()).services;
    assert.deepEqual(r.map(s => s.ok), [false, false, false, false, null]);
    assert.match(r[0].message, /nicht erreichbar/);
  } finally { await own.stop(); }
});

test('rejects wrong input with an explanation', async () => {
  const own = await startServer({ env: services.env });
  try {
    const cases = [
      [{ ...trip(), from: null }, /Startadresse/],
      [{ ...trip(), to: { name: 'x', lat: 999, lon: 0, tz: 'Europe/Vienna' } }, /Zieladresse/],
      [{ ...trip(), to: { ...GRAZ, tz: '../../etc/passwd' } }, /Zeitzone/],
      [{ ...trip(), end: trip().start }, /nach dem Beginn/],
      [{ ...trip(), start: '2020-01-01T10:00' }, /Vergangenheit/],
      [{ ...trip(), start: ['x'] }, /Beginn und Ende/]
    ];
    for (const [body, message] of cases) {
      const res = await own.plan(body);
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, message);
    }
    assert.equal((await own.plan(trip())).status, 429, 'more than 6 searches a minute are refused');
  } finally { await own.stop(); }
});

test('only the Ingress proxy may connect', async () => {
  const locked = await startServer({ env: { ...services.env, ALLOWED_PROXY_IPS: '172.30.32.2' } });
  try {
    for (const p of ['/', '/api/info', '/app.js']) {
      const res = await fetch(locked.base + p, { headers: { 'X-Forwarded-For': '172.30.32.2' } });
      assert.equal(res.status, 403, p);
    }
  } finally { await locked.stop(); }
});

test('security headers, no server files, no foreign forms', async () => {
  const res = await app.get('/');
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.ok(!(await res.text()).includes('{{version}}'));
  for (const p of ['/../config.yaml', '/%2e%2e/config.yaml', '/..%2fbackend%2fserver.js', '/data/options.json']) {
    assert.ok([400, 403, 404].includes((await app.get(p)).status), p);
  }
  // Other websites can only send simple forms, never JSON
  const form = await fetch(`${app.base}/api/plan`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(trip()) });
  assert.equal(form.status, 400);
});

test('address service down: clear message', async () => {
  services.state.fail = 'transitous';
  const res = await app.get('/api/places?text=irgendwo');
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /Transitous/);
});

test('costs only for a known plan, one hotel search however often they are asked for', async () => {
  const send = (body, type = 'application/json') => fetch(`${app.base}/api/costs`, { method: 'POST', headers: { 'Content-Type': type }, body });
  const hotels = () => services.requests.filter(r => r.query.engine === 'google_hotels').length, before = hotels();
  const p = await (await app.plan(trip({ to: { ...HAMBURG, town: 'Hamburg', country: 'DE' }, start: trip().start.replace('T13:00', 'T07:30') }))).json();
  assert.equal(hotels(), before);
  assert.ok(!('costs' in p) && !JSON.stringify(p.options).includes('"costs"'));
  const answers = await Promise.all([1, 2, 3].map(async () => (await send(JSON.stringify({ id: p.id }))).json()));
  assert.ok(answers[0].options.every(o => o.costs.items.length));
  assert.deepEqual(answers[1], answers[0]);
  assert.equal(hotels(), before + 1);
  for (const body of ['{}', '{"id":"x"}', '{"id":{"a":1}}', '{"id":"__proto__"}']) assert.equal((await send(body)).status, 404);
  assert.equal((await send(JSON.stringify({ id: p.id }), 'text/plain')).status, 404, 'other websites can only send plain text');
});

test('version, options and translations fit together', () => {
  const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const config = read('config.yaml'), version = config.match(/^version: "(\d{12})"$/m)?.[1];
  assert.ok(version, 'version has the format YYYYMMDDHHMM');
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${version}$`, 'm'));
  const keys = [...config.split('schema:')[1].matchAll(/^  (\w+):/gm)].map(m => m[1]);
  assert.ok(keys.length);
  for (const lang of ['de', 'en']) for (const k of keys) assert.match(read(`translations/${lang}.yaml`), new RegExp(`^  ${k}:$`, 'm'));
  // The second entrance may exist, but Home Assistant must not open it on its own
  assert.deepEqual(config.match(/^ports:\n((?:  .*\n)+)/m)[1].trim().split('\n'), ['28650/tcp: null']);
  assert.doesNotMatch(config, /^(host_network|privileged|full_access|homeassistant_api|hassio_api|map):/m);
});

test('a cancelled or abandoned search asks nothing new', async () => {
  const own = await startServer({ env: services.env, options: { serpapi_key: KEY } }); // a fresh cache and limit
  const search = 'ab'.repeat(16), asked = p => services.requests.filter(r => r.path.startsWith(p)).length;
  const send = (path, body, signal) => fetch(`${own.base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const started = async n => { while (asked('/table/') < n) await pause(5); };
  services.state.slowRoads = 200;
  try {
    const running = send('plan', trip({ search }));
    await started(1);
    assert.equal((await send('cancel', { search: 'cd'.repeat(16) })).status, 204, 'other names change nothing');
    assert.equal((await send('cancel', { search })).status, 204);
    assert.equal((await running).status, 409);
    const page = new AbortController();
    const left = send('plan', trip({ to: { ...HAMBURG, lat: 53.6 } }), page.signal).catch(() => {});
    await started(2);
    page.abort();
    await left;
    await pause(600);
    assert.equal(asked('/search.json') + asked('/api/v6/plan'), 0);
    assert.equal((await send('plan', trip({ search }))).status, 200, 'the same search works afterwards');
    assert.ok(asked('/search.json') > 0);
  } finally { services.state.slowRoads = 0; await own.stop(); }
});
