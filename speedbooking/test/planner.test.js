// The route search itself, with made-up timetables
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { planTrip, nearAirports, crow } from '../backend/planner.js';
import { readFlight, readItinerary, readPlace, SourceError } from '../backend/sources.js';
import { local, utc, zoneOf, isZone } from '../backend/time.js';
import { GRAZ, HAMBURG, LONDON, fakeFlights, fakeItineraries } from './helpers.js';

const airports = JSON.parse(fs.readFileSync(new URL('../backend/data/airports.json', import.meta.url)));
const NOW = Date.parse('2027-01-01T00:00:00Z');
const source = (extra = {}) => ({
  roads: async p => p.map(a => p.map(b => ({ km: Math.round(crow(a, b) * 1.3), min: Math.round(crow(a, b) * 1.3 / 90 * 60) }))),
  transit: async q => fakeItineraries(q).map(readItinerary),
  flights: null, ...extra
});
const direct = times => async (from, to, date) => {
  const pick = l => l.find(c => ['GRZ', 'HAM'].includes(c));
  return fakeFlights(pick(from), pick(to), date, times).map(readFlight);
};
const plan = (extra, src, config) => planTrip({ from: GRAZ, to: HAMBURG, start: '2027-01-26T13:00', end: '2027-01-26T16:00', ...extra }, src ?? source(), airports, config, NOW);

function checkOption(o) {
  for (const w of [o.out, o.back]) {
    assert.equal(w.steps[0].start, w.dep);
    w.steps.forEach((s, i) => {
      assert.ok(s.end >= s.start, `${o.title}: ${s.text}`);
      if (i) assert.equal(s.start, w.steps[i - 1].end, `${o.title}: gap before "${s.text}"`);
    });
  }
  assert.equal(o.total, o.out.min + o.out.wait + o.back.min + o.back.wait);
}

test('sorts by total time, steps have no gaps, everyone is on time', async () => {
  const p = await plan({}, source({ flights: direct() }));
  assert.ok(p.options.length >= 3);
  p.options.forEach(checkOption);
  assert.deepEqual(p.options.map(o => o.total), p.options.map(o => o.total).sort((a, b) => a - b));
  const start = utc('2027-01-26', '13:00', 'Europe/Berlin'), end = utc('2027-01-26', '16:00', 'Europe/Berlin');
  for (const o of p.options) {
    assert.ok(o.out.arr <= start - 30 * 60000, `${o.title} arrives in time`);
    assert.ok(o.back.dep >= end, `${o.title} leaves after the appointment`);
  }
});

test('flight option contains the way to the airport and the last mile', async () => {
  const p = await plan({}, source({ flights: direct() }));
  const f = p.options.find(o => o.type === 'plane');
  assert.equal(f.title, 'Flug GRZ – HAM');
  assert.equal(f.out.steps[0].kind, 'car');
  assert.equal(f.out.steps.filter(s => s.kind === 'plane').length, 1);
  assert.notEqual(f.out.steps.at(-1).kind, 'plane');
  assert.equal(f.out.steps.find(s => s.kind === 'plane').estimated, false);
  assert.equal(p.hints.length, 0);
});

test('two searches per trip are enough for flights on the day', async () => {
  let n = 0;
  const flights = direct();
  await plan({ start: '2027-01-26T14:00' }, source({ flights: (...a) => { n++; return flights(...a); } }));
  assert.equal(n, 2);
});

test('early appointment: travel the day before', async () => {
  const p = await plan({ start: '2027-01-26T08:00' }, source({ flights: direct() }));
  for (const o of p.options) {
    checkOption(o);
    assert.equal(o.out.night, true, o.title);
    assert.equal(local(o.out.arr, 'Europe/Berlin').date, '2027-01-25', o.title);
    assert.equal(o.out.wait, 0);
  }
});

test('late end: return the next day', async () => {
  const p = await plan({ end: '2027-01-26T22:00' }, source({ flights: direct() }));
  for (const o of p.options) {
    assert.equal(o.back.night, true, o.title);
    assert.equal(local(o.back.dep, 'Europe/Berlin').date, '2027-01-27', o.title);
  }
});

test('routes that should have started already are left out', async () => {
  const late = Date.parse('2027-01-26T09:00:00Z');
  const p = await planTrip({ from: GRAZ, to: HAMBURG, start: '2027-01-26T13:00', end: '2027-01-26T16:00' }, source(), airports, {}, late);
  assert.equal(p.options.length, 0);
  assert.match(p.notes.join(), /Zu knapp/);
});

test('without a flight key: only a hint, never a ranked flight', async () => {
  const p = await plan();
  assert.ok(p.options.every(o => o.type !== 'plane'));
  assert.ok(p.hints.length > 0);
});

test('time zones: appointment in London is local time there', async () => {
  const p = await plan({ to: LONDON });
  assert.equal(p.start, Date.parse('2027-01-26T13:00:00Z'));
});

test('no road between start and destination: no car option', async () => {
  const p = await plan({}, source({ roads: async l => l.map(() => l.map(() => null)) }));
  assert.ok(p.options.length && p.options.every(o => o.type !== 'car'));
});

test('one failing service does not stop the others', async () => {
  const broken = name => async () => { throw new SourceError(name, 'ist nicht erreichbar'); };
  const noTrain = await plan({}, source({ transit: broken('Transitous') }));
  assert.equal(noTrain.options[0].type, 'car');
  assert.match(noTrain.notes.join(), /Transitous/);
  const noRoad = await plan({}, source({ roads: broken('OSRM') }));
  assert.ok(noRoad.options.some(o => o.type === 'car'));
  assert.match(noRoad.notes.join(), /geschätzt/);
  const noFlight = await plan({}, source({ flights: broken('SerpApi') }));
  assert.ok(noFlight.options.length);
  assert.match(noFlight.notes.join(), /SerpApi/);
});

const VIENNA = { name: 'Wien', lat: 48.2, lon: 16.37, tz: 'Europe/Vienna' };
test('short trips do not look for airports', async () => {
  let points;
  const s = source(), roads = s.roads;
  s.roads = p => { points ??= p.length; return roads(p); };
  const p = await plan({ to: VIENNA }, s);
  assert.equal(points, 2);
  assert.equal(p.hints.length, 0);
});

test('the buffer option moves the arrival', async () => {
  const p = await plan({ to: VIENNA }, source(), { buffer: 60 });
  assert.equal(p.options.find(o => o.type === 'car').out.arr, utc('2027-01-26', '12:00', 'Europe/Vienna'));
});

test('local times, also around daylight saving', () => {
  assert.equal(utc('2027-07-01', '12:00', 'Europe/Vienna'), Date.parse('2027-07-01T10:00:00Z'));
  assert.equal(utc('2027-03-28', '03:30', 'Europe/Vienna'), Date.parse('2027-03-28T01:30:00Z'));
  assert.equal(utc('2027-03-28', '01:30', 'Europe/Vienna'), Date.parse('2027-03-28T00:30:00Z'));
  assert.equal(local(Date.parse('2027-01-01T23:30:00Z'), 'Europe/Vienna').date, '2027-01-02');
});

test('airport list: valid codes, coordinates and time zones', () => {
  for (const a of airports) {
    assert.match(a.code, /^[A-Z]{3}$/);
    assert.ok(Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180, a.code);
    assert.ok(isZone(zoneOf(a.country, a.lon)), `${a.code} ${a.country}`);
  }
  assert.equal(nearAirports(airports, GRAZ)[0].code, 'GRZ');
});

// Shape of real answers: nameless drop-off points, short walks between trains
test('steps have names and changing trains is one step', async () => {
  const at = m => new Date(Date.parse('2027-01-26T00:00:00Z') + m * 60000).toISOString();
  const legs = t => [['CAR_DROPOFF', 0, 12, 'START', ''], ['WALK', 12, 15, '', 'Bahnhof A'], ['HIGHSPEED_RAIL', 15, 90, 'Bahnhof A', 'Bahnhof B', 'ICE 1'],
    ['WALK', 90, 95, 'Bahnhof B', 'Bahnhof B'], ['HIGHSPEED_RAIL', 98, 180, 'Bahnhof B', 'Bahnhof C', 'ICE 2'], ['CAR_DROPOFF', 180, 190, 'Bahnhof C', ''], ['WALK', 190, 191, '', 'END']]
    .map(([mode, a, b, x, y, line]) => ({ mode, startTime: at(t + a), endTime: at(t + b), from: { name: x }, to: { name: y }, displayName: line }));
  const transit = async q => {
    if (!q.drive) return [];
    const t = q.arriveBy ? 480 : 960;
    return [readItinerary({ startTime: at(t), endTime: at(t + 191), transfers: 1, legs: legs(t) })];
  };
  const p = await plan({}, source({ transit }));
  const o = p.options.find(x => x.type === 'train');
  checkOption(o);
  assert.deepEqual(o.out.steps.map(s => s.text), ['Taxi bis Bahnhof A', 'Zu Fuß bis Bahnhof A', 'Bahnhof A – Bahnhof B',
    'Umsteigen in Bahnhof B', 'Bahnhof B – Bahnhof C', 'Taxi bis Rathausmarkt 1', 'Zu Fuß bis Rathausmarkt 1']);
  assert.equal(o.out.steps[3].min, 8);
  assert.equal(o.back.steps[0].kind, 'taxi');
  assert.equal(o.back.steps.at(-2).kind, 'taxi', 'nobody knows where the car would be parked');
});

// Home in the north, the main line runs through JUNCTION, a feeder bus and a local train lead there
const HOME = { name: 'Dorf 1', lat: 48.6, lon: 16, tz: 'Europe/Vienna' };
const GOAL = { name: 'Ziel 1', lat: 47.8, lon: 13, tz: 'Europe/Vienna' };
const STOPS = { Haltestelle: [48.45, 16], Kleinstadt: [48.42, 16], Knoten: [48.35, 16], Westbahnhof: [48.4, 15.6], Zielbahnhof: [47.82, 13] };
const T = (day, clock) => Date.parse(`2027-01-${day}T${clock}:00+01:00`);
const ride = (day, mode, a, b, x, y, line = 'Z 1') => ({ mode, startTime: new Date(T(day, a)).toISOString(), endTime: new Date(T(day, b)).toISOString(),
  from: { name: x, lat: STOPS[x]?.[0], lon: STOPS[x]?.[1] }, to: { name: y, lat: STOPS[y]?.[0], lon: STOPS[y]?.[1] }, displayName: line });
const trail = (...legs) => readItinerary({ startTime: legs[0].startTime, endTime: legs.at(-1).endTime, legs });
const OUT = trail(ride(26, 'CAR_DROPOFF', '06:00', '06:20', 'START', ''), ride(26, 'WALK', '06:20', '06:25', '', 'Haltestelle'),
  ride(26, 'BUS', '06:25', '06:32', 'Haltestelle', 'Kleinstadt'), ride(26, 'SUBURBAN', '06:36', '06:46', 'Kleinstadt', 'Knoten'),
  ride(26, 'HIGHSPEED_RAIL', '06:55', '10:00', 'Knoten', 'Zielbahnhof', 'RJ 1'), ride(26, 'WALK', '10:00', '10:10', 'Zielbahnhof', 'END'));
const BACK = via => trail(ride(26, 'WALK', '16:05', '16:15', 'START', 'Zielbahnhof'), ride(26, 'HIGHSPEED_RAIL', '16:15', '19:20', 'Zielbahnhof', via, 'RJ 2'),
  ride(26, 'CAR_DROPOFF', '19:20', '19:55', via, 'END'));
const byTrain = async (answer) => {
  const asked = [];
  const p = await planTrip({ from: HOME, to: GOAL, start: '2027-01-26T11:00', end: '2027-01-26T16:00' }, source({
    // Without a car there is no connection here, so that only the variant with the car is left
    transit: async q => { if (!q.drive) return []; asked.push(q); return answer(q); }
  }), airports, {}, NOW);
  return { o: p.options.find(x => x.type === 'train'), asked };
};

test('who sits in the car drives on to the main station, in both directions', async () => {
  const { o, asked } = await byTrain(async q => (q.arriveBy ? [OUT] : [trail(ride(26, 'WALK', '16:05', '16:15', 'START', 'Zielbahnhof'),
    ride(26, 'HIGHSPEED_RAIL', '16:15', '19:20', 'Zielbahnhof', 'Knoten', 'RJ 2'), ride(26, 'SUBURBAN', '19:30', '19:40', 'Knoten', 'Kleinstadt'), ride(26, 'CAR_DROPOFF', '19:40', '20:00', 'Kleinstadt', 'END'))]));
  checkOption(o);
  assert.equal(asked.length, 2);
  assert.equal(o.title, 'Bahn mit Auto zum Bahnhof');
  assert.deepEqual(o.out.steps.map(s => s.text), ['Auto bis Knoten', 'Parken und Weg zum Bahnsteig', 'Knoten – Zielbahnhof', 'Zu Fuß bis Ziel 1']);
  assert.deepEqual(o.back.steps.map(s => s.text), ['Zu Fuß bis Zielbahnhof', 'Zielbahnhof – Knoten', 'Weg zum Auto', 'Auto bis Dorf 1']);
  assert.ok(o.out.steps[0].km > 0 && o.out.dep > T(26, '06:00'));
});

test('the own car is picked up where it was parked: one more search for that station', async () => {
  const { o, asked } = await byTrain(async q => {
    if (q.drive !== 'atDestination') return q.arriveBy ? [OUT] : [BACK('Westbahnhof')];
    return q.arriveBy ? [] : [trail(ride(26, 'WALK', '16:20', '16:30', 'START', 'Zielbahnhof'), ride(26, 'HIGHSPEED_RAIL', '16:30', '19:40', 'Zielbahnhof', 'Knoten', 'RJ 3'), ride(26, 'WALK', '19:40', '19:42', 'Knoten', 'END'))];
  });
  checkOption(o);
  assert.equal(o.title, 'Bahn mit Auto zum Bahnhof');
  assert.equal(o.out.steps[0].text, 'Auto bis Knoten');
  assert.deepEqual(o.back.steps.map(s => s.text), ['Zu Fuß bis Zielbahnhof', 'Zielbahnhof – Knoten', 'Zu Fuß bis Knoten', 'Weg zum Auto', 'Auto bis Dorf 1']);
  assert.ok(asked.some(q => q.drive === 'atDestination' && !q.arriveBy && Math.abs(q.to.lat - STOPS.Knoten[0]) < 1e-9));
});

test('no way back to the parked car: then it is a taxi, never the own car', async () => {
  const { o } = await byTrain(async q => (q.drive === 'atDestination' ? [] : q.arriveBy ? [OUT] : [BACK('Westbahnhof')]));
  checkOption(o);
  assert.equal(o.title, 'Bahn mit Taxi zum Bahnhof');
  assert.ok([...o.out.steps, ...o.back.steps].every(s => s.kind !== 'car'));
  assert.equal(o.out.steps[0].text, 'Taxi bis Knoten');
  assert.equal(o.back.steps.at(-1).text, 'Taxi bis Dorf 1');
});

test('flights leave from and return to the airport where the car is parked', async () => {
  const p = await plan({}, source({ flights: direct() }));
  for (const o of p.options.filter(x => x.type === 'plane')) {
    const [there, home] = [o.out, o.back].map(w => w.steps.find(s => s.kind === 'plane').text.match(/[A-Z]{3}/g));
    assert.equal(home[1], there[0]);
  }
});

test('unusable answers from services are skipped', () => {
  assert.equal(readPlace({ name: 'X', lat: 'a', lon: 1 }), null);
  assert.equal(readPlace(null), null);
  assert.equal(readFlight({ flights: [] }), null);
  assert.equal(readItinerary({ legs: [] }), null);
  const [it] = fakeItineraries({ from: GRAZ, to: HAMBURG, time: NOW, arriveBy: false });
  it.legs[1].cancelled = true;
  assert.equal(readItinerary(it), null);
});
