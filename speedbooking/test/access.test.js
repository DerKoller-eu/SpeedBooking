// The second entrance: password, cookie, brake. The Ingress entrance must stay separate.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { clientKey, createAccess, createBrake, createTunnel, openLogouts } from '../backend/access.js';
import { startServer, startServices, trip } from './helpers.js';

const PASSWORD = 'nur-fuer-den-test-1';
const HTTPS = { 'X-Forwarded-Proto': 'https' };
let services;
before(async () => { services = await startServices(); });
after(() => services.stop());

const run = async (options, job, extra = {}) => {
  const app = await startServer({ options: { external_password: PASSWORD, ...options }, ...extra, env: { ...services.env, ...extra.env } });
  try { return await job(app); } finally { await app.stop(); }
};
const TUNNEL = { env: { APP_NETWORK: '127.0.0.' } };
const login = (app, password, headers = {}) => fetch(`${app.external}/login`, {
  method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ password })
});
const cookieOf = res => res.headers.get('set-cookie')?.split(';')[0];
const info = (app, cookie, headers = {}) => fetch(`${app.external}/api/info`, { headers: { ...(cookie && { Cookie: cookie }), ...headers } });

test('without a password, or with a short one, nothing listens on the port', async () => {
  for (const [external_password, state] of [['', 'off'], ['kurz', 'short'], ['elf-zeichen', 'short']]) {
    await run({ external_password }, async app => {
      await assert.rejects(fetch(app.external), /fetch failed/);
      assert.equal((await (await app.get('/api/info')).json()).external, state);
    });
  }
});

test('nothing but the login page is visible without a login', () => run({}, async app => {
  const page = await fetch(app.external);
  assert.equal(page.status, 401);
  assert.match(await page.text(), /type="password"/);
  for (const p of ['/api/info', '/api/places?text=haupt', '/API/info', '/api', '//api/info']) {
    assert.ok([303, 401].includes((await fetch(app.external + p, { redirect: 'manual' })).status), p);
  }
  for (const p of ['/app.js', '/index.html', '/login.html', '/style.css/', '/%61pp.js', '/STYLE.css']) {
    assert.notEqual((await fetch(app.external + p, { redirect: 'manual' })).status, 200, p);
  }
  for (const p of ['/api/plan', '/api/cancel', '/api/check', '/logout']) {
    const res = await fetch(app.external + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(trip()) });
    assert.equal(res.status, 401, p);
  }
  // Pretending to be Home Assistant or already checked does not help
  for (const h of ['X-Forwarded-For', 'X-Real-IP', 'CF-Connecting-IP']) assert.equal((await info(app, null, { [h]: '172.30.32.2' })).status, 401);
  for (const h of [{ 'X-Ingress-Path': '/api/hassio_ingress/x' }, { 'X-Remote-User-Id': '1' }]) assert.equal((await info(app, null, h)).status, 401);
  assert.equal((await fetch(`${app.external}/style.css`)).status, 200);
  for (const font of ['inter-latin', 'space-grotesk-latin']) assert.equal((await fetch(`${app.external}/fonts/${font}.woff2`)).status, 200, font);
}));

test('login gives a protected cookie that opens the app', () => run({}, async app => {
  const res = await login(app, PASSWORD, HTTPS);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/');
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /^__Host-speedbooking=/);
  for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(cookie.includes(flag), flag);
  assert.ok(!cookie.includes(PASSWORD));
  const answer = await info(app, cookieOf(res), HTTPS);
  assert.equal(answer.status, 200);
  assert.equal((await answer.json()).viaPassword, true);
  assert.match(answer.headers.get('strict-transport-security'), /max-age/);
  assert.equal(answer.headers.get('x-frame-options'), 'DENY');
  assert.equal(answer.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.ok(!app.output().includes(PASSWORD));
  // At home without HTTPS a browser would refuse a Secure cookie
  assert.doesNotMatch((await login(app, PASSWORD)).headers.get('set-cookie'), /Secure|__Host/);
}));

test('Cloudflare Rocket Loader keeps its hands off every script', () => {
  for (const page of ['index.html', 'login.html']) {
    const html = fs.readFileSync(new URL(`../frontend/${page}`, import.meta.url), 'utf8');
    for (const [tag] of html.matchAll(/<script[^>]*>/g)) assert.match(tag, /^<script data-cfasync="false"/, page);
  }
});

test('forged, changed and expired cookies are refused', () => run({}, async app => {
  const good = cookieOf(await login(app, PASSWORD)), [until, id, sig] = good.split('=')[1].split('.');
  assert.equal((await info(app, good)).status, 200);
  for (const bad of [`${Number(until) + 1}.${id}.${sig}`, `1.${id}.${sig}`, `${until}.${id}.`, `${until}.${id}.${'A'.repeat(43)}`, `${until}..`, '', 'true', 'x'.repeat(5000)]) {
    assert.equal((await info(app, `speedbooking=${bad}`)).status, 401, bad.slice(0, 40));
  }
}));

test('logging out ends the login on the server, not only in the browser', () => run({}, async app => {
  const a = cookieOf(await login(app, PASSWORD)), b = cookieOf(await login(app, PASSWORD));
  const res = await fetch(`${app.external}/logout`, { method: 'POST', headers: { Cookie: a } });
  assert.equal(res.status, 204);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await info(app, a)).status, 401);
  assert.equal((await info(app, b)).status, 200);
}));

test('a login survives a restart but not a new password', async () => {
  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedbooking-secret-'));
  try {
    const cookie = await run({}, async app => cookieOf(await login(app, PASSWORD)), { secretDir });
    assert.equal(fs.statSync(path.join(secretDir, 'session-secret')).mode & 0o777, 0o600);
    await run({}, async app => assert.equal((await info(app, cookie)).status, 200), { secretDir });
    await run({ external_password: 'ein-anderes-passwort' }, async app => assert.equal((await info(app, cookie)).status, 401), { secretDir });
  } finally { fs.rmSync(secretDir, { recursive: true }); }
});

test('a logout survives a restart', async () => {
  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedbooking-secret-'));
  try {
    const [gone, kept] = await run({}, async app => {
      const a = cookieOf(await login(app, PASSWORD)), b = cookieOf(await login(app, PASSWORD));
      assert.equal((await fetch(`${app.external}/logout`, { method: 'POST', headers: { Cookie: a } })).status, 204);
      return [a, b];
    }, { secretDir });
    assert.equal(fs.statSync(path.join(secretDir, 'logged-out')).mode & 0o777, 0o600);
    for (let restart = 1; restart <= 2; restart++) {
      await run({}, async app => {
        assert.equal((await info(app, gone)).status, 401, `restart ${restart}`);
        assert.equal((await info(app, kept)).status, 200);
      }, { secretDir });
    }
  } finally { fs.rmSync(secretDir, { recursive: true }); }
});

test('the list of logouts drops expired and damaged lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedbooking-logouts-')), file = path.join(dir, 'logged-out');
  const [a, b, c] = ['a', 'b', 'c'].map(x => x.repeat(22));
  try {
    openLogouts(file, () => 1000).add(a, 2000);
    openLogouts(file, () => 1000).add(b, 5000);
    fs.appendFileSync(file, `kaputt\n9000 ${c.slice(5)}`);
    const later = openLogouts(file, () => 3000);
    assert.deepEqual([a, b, c].map(later.has), [false, true, false]);
    assert.equal(fs.readFileSync(file, 'utf8'), `5000 ${b}\n`);
    const broken = openLogouts(path.join(dir, 'missing', 'x')); // no such folder: still works until the restart
    broken.add(a, Date.now() + 1000);
    assert.ok(broken.has(a));
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('marks of known browsers end with a new password', async () => {
  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedbooking-secret-')), next = 'ein-anderes-passwort';
  const markOf = res => res.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('speedbooking-device='));
  try {
    const marks = await run({}, async app => {
      const list = [];
      for (let i = 0; i < 8; i++) list.push(markOf(await login(app, PASSWORD)));
      return list;
    }, { secretDir });
    await run({ external_password: next }, async app => {
      for (const [i, Cookie] of marks.entries()) assert.equal((await login(app, 'falsch', { Cookie })).status, i < 5 ? 401 : 429, `guess ${i + 1}`);
    }, { secretDir });
  } finally { fs.rmSync(secretDir, { recursive: true }); }
});

test('guessing is stopped, also with forged addresses', () => run({}, async app => {
  const inSession = cookieOf(await login(app, PASSWORD));
  for (let i = 0; i < 5; i++) assert.equal((await login(app, `falsch-${i}`, { 'CF-Connecting-IP': `203.0.113.${i}`, 'X-Forwarded-For': `203.0.113.${i}` })).status, 401);
  const res = await login(app, PASSWORD, { 'CF-Connecting-IP': '203.0.113.99' });
  assert.equal(res.status, 429, 'even the right password has to wait');
  assert.ok(Number(res.headers.get('retry-after')) > 0);
  assert.equal((await info(app, inSession)).status, 200, 'who is logged in stays logged in');
  assert.equal((await app.get('/api/info')).status, 200, 'Home Assistant is not affected');
}));

test('behind the tunnel every visitor has an own limit and only HTTPS works', () => run({ tunnel_app: 'localhost' }, async app => {
  const from = ip => ({ ...HTTPS, 'CF-Connecting-IP': ip });
  for (let i = 0; i < 5; i++) await login(app, 'falsch', from('203.0.113.1'));
  assert.equal((await login(app, PASSWORD, from('203.0.113.1'))).status, 429);
  assert.equal((await login(app, PASSWORD, from('203.0.113.2'))).status, 303);
  const plain = await fetch(app.external, { redirect: 'manual', headers: { 'X-Forwarded-Proto': 'http' } });
  assert.notEqual(plain.status, 200);
  assert.equal((await login(app, PASSWORD, { 'X-Forwarded-Proto': 'http', 'CF-Connecting-IP': '203.0.113.3' })).status, 403);
}, TUNNEL));

test('other apps in the network are not believed about the address', () => run({ tunnel_app: 'localhost' }, async app => {
  // 127.0.0.2 stands for another app, localhost for the tunnel
  const guess = (password, ip) => new Promise((resolve, reject) => {
    const req = http.request(`${app.external}/login`, { method: 'POST', localAddress: '127.0.0.2', agent: false,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': ip, ...HTTPS } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject).end(`password=${password}`);
  });
  const answers = [];
  for (let i = 0; i < 110; i++) answers.push(await guess('falsch', `198.51.${i}.1`));
  assert.deepEqual([answers.filter(s => s === 401).length, answers.filter(s => s === 429).length], [5, 105]);
  assert.equal((await login(app, PASSWORD, { ...HTTPS, 'CF-Connecting-IP': '203.0.113.9' })).status, 303, 'nobody else is locked out');
}, TUNNEL));

test('parallel guesses do not slip through', () => run({ tunnel_app: 'localhost' }, async app => {
  const all = await Promise.all(Array.from({ length: 30 }, () => login(app, 'falsch', { ...HTTPS, 'CF-Connecting-IP': '203.0.113.1' })));
  assert.equal(all.filter(r => r.status === 401).length, 5);
}, TUNNEL));

test('the address of the tunnel app: looked up again after a while, unknown = nobody', async () => {
  let t = 0, asked = 0, answer = async () => [{ address: '172.30.33.5' }];
  const tunnel = createTunnel('x', { lookup: (...a) => { asked++; return answer(...a); }, ttl: 1000, now: () => t });
  assert.deepEqual(await Promise.all([tunnel(), tunnel()]), [['172.30.33.5'], ['172.30.33.5']]);
  assert.equal(asked, 1);
  t = 1000;
  answer = async () => { throw new Error('ENOTFOUND'); };
  assert.deepEqual(await tunnel(), []);
});

test('other websites cannot send anything', () => run({}, async app => {
  assert.equal((await login(app, PASSWORD, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await login(app, PASSWORD, { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await login(app, PASSWORD, { 'Sec-Fetch-Site': 'same-origin' })).status, 303);
}));

test('odd login requests do not crash', () => run({}, async app => {
  const send = (type, body) => fetch(`${app.external}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': type }, body });
  assert.equal((await send('application/x-www-form-urlencoded', 'password=a&password=b')).status, 401);
  assert.equal((await send('application/json', '{"password":["x"]}')).status, 401);
  assert.equal((await send('application/x-www-form-urlencoded', `password=${'x'.repeat(5000)}`)).status, 413);
  assert.equal((await info(app)).status, 401);
}));

test('a flood of guesses does not lock out a browser that was logged in before', () => run({ tunnel_app: 'localhost' }, async app => {
  const from = ip => ({ ...HTTPS, 'CF-Connecting-IP': ip });
  const first = await login(app, PASSWORD, from('203.0.113.1'));
  const mark = first.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('__Host-speedbooking-device='));
  assert.ok(first.headers.getSetCookie().every(c => /HttpOnly; SameSite=Lax; Secure/.test(c)));
  assert.equal((await info(app, mark, HTTPS)).status, 401, 'the mark alone opens nothing');
  assert.equal((await info(app, mark.replace('-device', ''), HTTPS)).status, 401, 'nor as a login cookie');
  for (let i = 0; i < 100; i++) await login(app, 'falsch', from(`198.51.${i}.1`));
  assert.equal((await login(app, PASSWORD, from('203.0.113.2'))).status, 429, 'unknown browsers wait');
  assert.equal((await login(app, PASSWORD, { ...from('203.0.113.2'), Cookie: `${mark}x` })).status, 429, 'a forged mark does not help');
  for (let i = 0; i < 4; i++) assert.equal((await login(app, 'falsch', { ...from(`203.0.113.${i}`), Cookie: mark })).status, 401);
  assert.equal((await login(app, PASSWORD, { ...from('203.0.113.2'), Cookie: mark })).status, 303);
  for (let i = 0; i < 5; i++) await login(app, 'falsch', { ...from(`203.0.113.${i}`), Cookie: mark });
  assert.equal((await login(app, PASSWORD, { ...from('203.0.113.77'), Cookie: mark })).status, 429, 'five guesses per known browser');
}, TUNNEL));

test('the mark of a known browser expires on the server', async () => {
  let t = Date.now();
  const app = express().use(createAccess({ password: PASSWORD, secret: Buffer.alloc(32, 1), logouts: { has: () => false }, loginPage: '{{message}}', brake: createBrake({ overall: 1, now: () => t }), now: () => t }));
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const send = (password, Cookie) => login({ external: `http://127.0.0.1:${server.address().port}` }, password, Cookie && { Cookie });
  try {
    const mark = (await send(PASSWORD)).headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.includes('-device='));
    await send('falsch');
    assert.equal((await send(PASSWORD, mark)).status, 303);
    t += 366 * 86400000;
    await send('falsch');
    assert.equal((await send(PASSWORD, mark)).status, 429);
  } finally { server.closeAllConnections(); server.close(); }
});

test('the brake: window, overall limit, one IPv6 line is one client', () => {
  let t = 0;
  const b = createBrake({ perClient: 2, overall: 4, window: 60000, now: () => t });
  b.failed('a'); b.failed('a');
  assert.ok(b.blocked('a') > 0);
  assert.equal(b.blocked('b'), 0);
  b.failed('b'); b.failed('c');
  assert.ok(b.blocked('d') > 0, 'overall limit');
  assert.equal(b.blocked('k1', true), 0, 'known devices are not affected');
  for (const k of ['k1', 'k2', 'k3', 'k4']) b.failed(k, true);
  assert.ok(b.blocked('k5', true) > 0, 'but have an overall limit too');
  t = 60001;
  assert.equal(b.blocked('a'), 0);
  assert.equal(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:2:ffff::9'));
  assert.notEqual(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:3::1'));
  assert.equal(clientKey('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(clientKey('unsinn'), 'unknown');
});
