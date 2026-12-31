// Test helpers: the real server as a child process, plus stand-ins for all outside services.
// No test talks to the internet.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crow } from '../backend/planner.js';
import { addDays, local, utc } from '../backend/time.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN = 60000;

export const GRAZ = { name: 'Hauptplatz 1', lat: 47.0707, lon: 15.4382, tz: 'Europe/Vienna' };
export const HAMBURG = { name: 'Rathausmarkt 1', lat: 53.5503, lon: 9.992, tz: 'Europe/Berlin' };
export const LONDON = { name: 'Trafalgar Square', lat: 51.508, lon: -0.128, tz: 'Europe/London' };

export const inDays = n => addDays(local(Date.now(), 'Europe/Vienna').date, n);
export const trip = (extra = {}) => ({ from: GRAZ, to: HAMBURG, start: `${inDays(14)}T13:00`, end: `${inDays(14)}T16:00`, ...extra });

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

// One train per hour with a walk at both ends and one change, 75 km/h as the crow flies
export function fakeItineraries({ from, to, time, arriveBy, drive }) {
  const travel = 80 + Math.round(crow(from, to) / 75 * 60) - (drive ? 40 : 0), out = [];
  for (let i = 0; i < 5; i++) {
    const hour = Math.floor(time / (60 * MIN)) * 60 * MIN;
    const start = arriveBy ? hour - (travel + i * 60) * MIN : hour + (60 + i * 60) * MIN;
    const at = m => new Date(start + m * MIN).toISOString();
    const near = p => ({ lat: p.lat + 0.05, lon: p.lon }), spots = { 'Bahnhof A': near(from), 'Bahnhof B': { lat: (from.lat + to.lat) / 2, lon: (from.lon + to.lon) / 2 }, 'Bahnhof C': near(to) };
    const leg = (mode, a, b, x, y, line) => ({ mode, startTime: at(a), endTime: at(b), from: { name: x, ...spots[x] }, to: { name: y, ...spots[y] }, displayName: line });
    const mid = Math.round(travel / 2), street = drive ? 'CAR_DROPOFF' : 'WALK';
    out.push({ startTime: at(0), endTime: at(travel), transfers: 1, legs: [
      leg(street, 0, 10, 'START', 'Bahnhof A'), leg('HIGHSPEED_RAIL', 10, mid, 'Bahnhof A', 'Bahnhof B', 'RJ 100'),
      leg('REGIONAL_RAIL', mid + 12, travel - 10, 'Bahnhof B', 'Bahnhof C', 'RE 7'), leg(street, travel - 10, travel, 'Bahnhof C', 'END')
    ] });
  }
  return out;
}

// Three nonstop flights a day between the first two airports asked for
export function fakeFlights(from, to, date, times = ['06:40', '11:10', '19:30']) {
  return times.map(t => ({ total_duration: 95, price: 180, flights: [{
    departure_airport: { id: from, time: `${date} ${t}` }, arrival_airport: { id: to, time: `${date} ${t}` }, duration: 95, flight_number: 'XX 123'
  }] }));
}

// Hotels a few kilometres apart, cheapest first like the real answer
export const fakeHotels = (near = HAMBURG, list = [[89, 2], [118, 3], [164, 4]]) => list.map(([price, stars], i) => ({
  type: 'hotel', name: `Hotel ${i + 1}`, gps_coordinates: { latitude: near.lat + 0.01 * i, longitude: near.lon },
  rate_per_night: { extracted_lowest: price }, extracted_hotel_class: stars, overall_rating: 4.2
}));

// Stand-in for Transitous, OSRM and SerpApi. Set `fail` to 'transitous', 'osrm' or 'serpapi' to break one.
export async function startServices() {
  const requests = [], state = { fail: null, places: null, raw: null, hotels: null, slowRoads: 0 }; // slowRoads: milliseconds until OSRM answers
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), q = Object.fromEntries(url.searchParams);
    requests.push({ path: url.pathname, query: q, headers: req.headers });
    if (state.raw) return state.raw(res);
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const point = s => { const [lat, lon] = s.split(',').map(Number); return { lat, lon }; };
    if (url.pathname === '/api/v1/geocode') {
      if (state.fail === 'transitous') return send(503, {});
      return send(200, state.places ?? [GRAZ, HAMBURG].filter(p => p.name.toLowerCase().startsWith(q.text.toLowerCase()) || q.text.startsWith('Wien')).map(p => ({
        type: 'ADDRESS', id: p.name, tokens: [], score: 1, areas: [{ name: p === GRAZ ? 'Graz' : 'Hamburg', adminLevel: 8, matched: true, default: true }],
        country: p === GRAZ ? 'AT' : 'DE', ...p })));
    }
    if (url.pathname === '/api/v6/plan') {
      if (state.fail === 'transitous') return send(503, {});
      return send(200, { itineraries: fakeItineraries({ from: point(q.fromPlace), to: point(q.toPlace), time: Date.parse(q.time),
        arriveBy: q.arriveBy === 'true', drive: q.preTransitModes.includes('CAR') }) });
    }
    if (url.pathname.startsWith('/table/v1/driving/')) {
      if (state.fail === 'osrm') return send(500, { message: 'broken' });
      const p = url.pathname.split('/').pop().split(';').map(s => { const [lon, lat] = s.split(',').map(Number); return { lat, lon }; });
      const m = p.map(a => p.map(b => crow(a, b) * 1300));
      return setTimeout(send, state.slowRoads, 200, { code: 'Ok', distances: m, durations: m.map(r => r.map(d => d / 25)) });
    }
    if (url.pathname === '/account.json') return state.fail === 'serpapi' ? send(401, { error: `Invalid API key ${q.api_key}` }) : send(200, { total_searches_left: 240 });
    if (url.pathname === '/search.json') {
      if (state.fail === 'serpapi') return send(401, { error: 'Invalid API key.' });
      if (q.engine === 'google_hotels') return send(200, { properties: state.hotels ?? fakeHotels() });
      return send(200, { best_flights: fakeFlights(q.departure_id.split(',').find(c => ['GRZ', 'HAM'].includes(c)), q.arrival_id.split(',').find(c => ['GRZ', 'HAM'].includes(c)), q.outbound_date) });
    }
    send(404, {});
  });
  const url = await listen(server);
  return { url, requests, state, env: { TRANSITOUS_URL: url, OSRM_URL: url, SERPAPI_URL: url },
    stop: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

// Starts backend/server.js on a free port. options = what Home Assistant writes to /data/options.json
export async function startServer({ env = {}, options = {}, secretDir } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedbooking-test-'));
  secretDir ??= dir;
  const optionsFile = path.join(dir, 'options.json');
  fs.writeFileSync(optionsFile, JSON.stringify(options));
  const freePort = async () => {
    const probe = http.createServer(), port = new URL(await listen(probe)).port;
    await new Promise(r => probe.close(r));
    return port;
  };
  const port = await freePort(), externalPort = await freePort();
  const child = spawn(process.execPath, ['backend/server.js'], {
    cwd: ROOT, env: { PATH: process.env.PATH, NODE_ENV: 'production', PORT: port, OPTIONS_FILE: optionsFile, EXTERNAL_PORT: externalPort, SECRET_FILE: path.join(secretDir, 'session-secret'), ...env }
  });
  let output = '';
  await new Promise((resolve, reject) => {
    const read = d => { output += d; if (output.includes('is running')) resolve(); };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', code => reject(new Error(`Server exited (${code}):\n${output}`)));
    setTimeout(() => reject(new Error(`Server did not start:\n${output}`)), 10000).unref();
  });
  const base = `http://127.0.0.1:${port}`;
  return {
    base, external: `http://127.0.0.1:${externalPort}`, output: () => output,
    get: p => fetch(base + p),
    plan: body => fetch(`${base}/api/plan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    check: () => fetch(`${base}/api/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
    stop: () => new Promise(resolve => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill();
    })
  };
}

export { utc, local };
