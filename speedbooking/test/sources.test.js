// Behaviour towards the outside services: redirects, huge or broken answers, daily limits
import test, { after, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createSources, CancelledError, SourceError } from '../backend/sources.js';
import { isZone } from '../backend/time.js';
import { GRAZ, HAMBURG, startServices } from './helpers.js';

const KEY = 'geheim';
const START = Date.now();
let services, stranger, visits = 0;
const make = extra => createSources({ serpapiKey: KEY, urls: { transitous: services.url, osrm: services.url, serpapi: services.url }, ...extra });
const ride = n => ({ from: GRAZ, to: HAMBURG, time: START + n * 3600000, arriveBy: true });
before(async () => {
  services = await startServices();
  stranger = http.createServer((req, res) => { visits++; res.end('{}'); });
  await new Promise(r => stranger.listen(0, '127.0.0.1', r));
});
after(async () => { await services.stop(); await new Promise(r => stranger.close(r)); });
afterEach(() => { services.state.raw = null; services.state.places = null; });

const calls = src => [src.geocode('Graz'), src.roads([GRAZ, HAMBURG]), src.transit(ride(1)), src.flights(['GRZ'], ['HAM'], '2027-01-26')];

test('never follows a redirect, so key and addresses stay with the service', async () => {
  services.state.raw = res => { res.writeHead(302, { Location: `http://127.0.0.1:${stranger.address().port}/` }); res.end(); };
  const src = make();
  for (const c of await Promise.allSettled(calls(src))) assert.ok(c.reason instanceof SourceError);
  const checks = await src.check();
  assert.ok(checks.every(c => c.ok === false && /Weiterleitung abgelehnt/.test(c.message)), JSON.stringify(checks));
  assert.equal(visits, 0);
});

test('stops reading huge answers', async () => {
  let sent = 0;
  services.state.raw = res => {
    const chunk = Buffer.alloc(1024 * 1024, 32);
    const more = () => { while (!res.destroyed && sent < 200) { sent++; if (!res.write(chunk)) return res.once('drain', more); } res.end(); };
    more();
  };
  await assert.rejects(make().geocode('Graz'), SourceError);
  assert.ok(sent < 60, `${sent} MB sent`);
});

test('strange answers are an error of the service, not a crash', async () => {
  for (const body of ['', 'null', '[]', '{}', '<html>', '[null,{"name":"x","lat":1,"lon":1,"areas":[null]}]', '{"code":"Ok"}',
    '{"itineraries":7}', '{"itineraries":[null,{"legs":[null]}]}', '{"best_flights":[null],"other_flights":"x"}']) {
    services.state.raw = res => res.end(body);
    const src = make();
    for (const c of await Promise.allSettled(calls(src))) if (c.status === 'rejected') assert.ok(c.reason instanceof SourceError, `${body}: ${c.reason}`);
    assert.equal((await src.check()).length, 5);
  }
});

test('one suggestion per address', async () => {
  const p = { type: 'ADDRESS', name: 'Hauptplatz 1', country: 'AT', lon: 15, tokens: [], areas: [] };
  services.state.places = [{ ...p, lat: 47 }, { ...p, lat: 47.001 }, { ...p, name: 'Hauptplatz 2', lat: 47 }];
  assert.deepEqual((await make().geocode('haupt')).map(x => x.name), ['Hauptplatz 1', 'Hauptplatz 2']);
});

test('daily limits count only real requests', async () => {
  const src = make({ perDay: { transit: 2, serpapi: 1 } });
  await src.transit(ride(1));
  await src.transit(ride(1));
  await src.transit(ride(2));
  await assert.rejects(src.transit(ride(3)), /Tageslimit/);
  const before = services.requests.length;
  await src.flights(['GRZ'], ['HAM'], '2027-01-26');
  await src.flights(['GRZ'], ['HAM'], '2027-01-26');
  await assert.rejects(src.flights(['GRZ'], ['HAM'], '2027-01-27'), /Tageslimit/);
  assert.equal(services.requests.length, before + 1);
  assert.match((await src.check())[1].message, /Tageslimit/);
});

test('many spellings of a time zone do not pile up', () => {
  for (let i = 0; i < 4096; i++) {
    const name = [...'europe/vienna'].map((c, n) => (i >> n & 1 ? c.toUpperCase() : c)).join('');
    assert.ok(isZone(name));
  }
  assert.ok(isZone('Europe/Berlin'));
  assert.ok(!isZone('Nirgendwo'));
});

test('cancelling one search does not disturb another that waits for the same answer', async () => {
  const src = make(), one = new AbortController(), two = new AbortController();
  const before = services.requests.length;
  const ask = c => src.forSearch(c.signal).flights(['GRZ'], ['HAM'], '2027-02-02');
  const [first, second] = [ask(one), ask(two)];
  one.abort();
  assert.equal((await second).length, 3);
  assert.equal((await first).length, 3);
  assert.equal(services.requests.length, before + 1);
  assert.throws(() => ask(one), CancelledError);
  const three = new AbortController(), queued = src.forSearch(three.signal).flights(['GRZ'], ['HAM'], '2027-02-03');
  three.abort();
  await assert.rejects(queued, CancelledError);
  assert.equal(services.requests.length, before + 1, 'cancelled before it was sent');
});
