// Costs: allowances, hotel limits, travellers
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allowanceDays, chooseHotel, dailyRate } from '../backend/costs.js';
import { readTrip } from '../backend/input.js';
import { crow, planTrip } from '../backend/planner.js';
import { SourceError, createSources, readFlight, readHotel, readItinerary, readPlace } from '../backend/sources.js';
import { GRAZ, HAMBURG, fakeFlights, fakeHotels, fakeItineraries, startServices, trip } from './helpers.js';

const airports = JSON.parse(fs.readFileSync(new URL('../backend/data/airports.json', import.meta.url)));
const from = { ...GRAZ, town: 'Graz', country: 'AT' }, to = { ...HAMBURG, town: 'Hamburg', country: 'DE' };
const H = 3600000;
const flights = (price = () => 180, times) => async (a, b, date) => {
  const pick = l => l.find(c => ['GRZ', 'HAM'].includes(c));
  return fakeFlights(pick(a), pick(b), date, times).map(f => readFlight({ ...f, price: price(f.flights[0].departure_airport.time.slice(11)) }));
};
const source = (extra = {}) => ({
  roads: async p => p.map(a => p.map(b => ({ km: Math.round(crow(a, b) * 1.3), min: Math.round(crow(a, b) * 1.3 / 90 * 60) }))),
  transit: async q => fakeItineraries(q).map(readItinerary), flights: flights(), hotels: async () => fakeHotels().map(readHotel), ...extra
});
const plan = (extra = {}, src = {}, config = {}) => planTrip({ from, to, start: '2027-01-26T13:00', end: '2027-01-26T16:00', ...extra },
  source(src), airports, config, Date.parse('2027-01-01T00:00:00Z'));
const item = (o, start) => o.costs.items.find(i => i.label.startsWith(start));
const sum = (o, n = 1) => o.costs.items.reduce((a, i) => a + i.fixed + i.person * n, 0);
const EARLY = { start: '2027-01-26T08:00' }; // needs a night

test('daily allowance: twelfths from the fourth hour, full from eleven, again for each day', () => {
  for (const [hours, days] of [[3, 0], [3.1, 4 / 12], [10, 10 / 12], [10.5, 11 / 12], [11.1, 1], [24, 1], [26, 1], [30, 1.5]]) {
    assert.ok(Math.abs(allowanceDays(hours * H) - days) < 1e-9, `${hours} h`);
  }
  assert.equal(dailyRate(from, to, 30), 35.3);
  assert.equal(dailyRate(from, { country: 'GB', town: 'London' }, 30), 41.4);
  assert.equal(dailyRate(from, { country: 'IT', town: 'Romano di Lombardia' }, 30), 35.8);
  assert.equal(dailyRate(from, { country: 'AT' }, 30), 30);
  assert.equal(dailyRate(from, { country: '' }, 30), 30);
  assert.equal(dailyRate(from, to, 0), 0);
});

test('own car: mileage, extra for passengers, value of the time', async () => {
  const o = (await plan()).options.find(x => x.type === 'car');
  const km = o.out.steps[0].km + o.back.steps[0].km, c = item(o, 'Kilometergeld');
  assert.ok(Math.abs(c.fixed + c.person - km * 0.5) < 0.02);
  assert.ok(Math.abs(c.fixed + c.person * 3 - km * 0.8) < 0.03);
  assert.ok(Math.abs(o.costs.time - o.total / 60 * 45) < 0.01);
});

test('flight: both fares, way to the airport, last mile', async () => {
  const o = (await plan()).options.find(x => x.type === 'plane');
  assert.equal(item(o, 'Flüge').person, 360);
  assert.ok(item(o, 'Kilometergeld'));
  assert.ok(item(o, 'Taxi') || item(o, 'Öffis'));
  assert.ok(Number.isFinite(sum(o)));
});

test('a train price is always marked as an estimate', async () => {
  const c = item((await plan()).options.find(x => x.type === 'train'), 'Bahn');
  assert.equal(c.estimated, true);
  assert.match(c.note, /kein echter Ticketpreis/);
});

test('a flight without a price is open, not free', async () => {
  const o = (await plan({}, { flights: flights(() => undefined) })).options.find(x => x.type === 'plane');
  assert.equal(item(o, 'Flüge').open, true);
  assert.equal(o.costs.open, true);
});

test('a clearly cheaper flight at a worse time is an option of its own', async () => {
  const p = await plan({ start: '2027-01-26T16:00', end: '2027-01-26T17:00' }, { flights: flights(t => (t === '06:40' ? 40 : 400), ['06:40', '11:10', '20:30']) }, { earliest: '04:00' });
  const planes = p.options.filter(o => o.type === 'plane');
  assert.equal(planes.length, 2);
  assert.equal(new Set(p.options.map(o => o.id)).size, p.options.length);
  assert.ok(item(planes[1], 'Flüge').person < item(planes[0], 'Flüge').person && planes[1].total > planes[0].total);
  assert.match(planes[1].title, /günstiger/);
});

test('no night, no hotel search', async () => {
  let n = 0;
  const p = await plan({ start: '2027-01-26T17:30', end: '2027-01-26T18:00' }, { hotels: async () => { n++; return []; } }, { earliest: '00:00', latest: '23:59' });
  const stays = p.options.filter(o => o.nights).length;
  assert.equal(n, stays ? 1 : 0);
  for (const o of p.options) assert.equal(!!item(o, 'Hotel'), o.nights > 0);
});

test('one hotel search for all routes, only with the town', async () => {
  const asked = [];
  const p = await plan(EARLY, { hotels: async q => { asked.push(q); return fakeHotels().map(readHotel); } });
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].town, asked[0].country, asked[0].checkin, asked[0].stars], ['Hamburg', 'DE', '2027-01-25', 3]);
  assert.ok(!JSON.stringify(asked).includes(HAMBURG.name));
  assert.equal(p.hotel.name, 'Hotel 2', 'the cheapest with three stars');
  for (const o of p.options) assert.equal(item(o, 'Hotel').person, 118 * o.nights);
});

test('an appointment over several days needs a hotel for every night', async () => {
  const p = await plan({ end: '2027-01-28T12:00' });
  for (const o of p.options) assert.equal(o.nights, 2 + (o.out.night ? 1 : 0) + (o.back.night ? 1 : 0), o.title);
});

test('no hotel within the limits: says so and leaves the price open', async () => {
  const p = await plan(EARLY, {}, { hotelMax: 100 });
  assert.equal(p.hotel.state, 'none');
  assert.equal(p.hotel.cheapest, 118);
  for (const o of p.options) { assert.equal(item(o, 'Hotel').open, true); assert.equal(item(o, 'Hotel').person, 0); }
});

test('hotel limits: price, stars, distance', () => {
  const at = (price, stars, km) => ({ price, stars, km }), pick = (list, hotelMax, hotelStars) => chooseHotel(list, { hotelMax, hotelStars }, h => h.km);
  assert.equal(pick([at(60, 3, 12), at(80, 3, 2)], 100, 3).price, 80, 'close by comes first');
  assert.equal(pick([at(60, 3, 12), at(120, 3, 2)], 100, 3).price, 60);
  assert.equal(pick([at(60, 3, 40)], 100, 3).state, 'none');
  assert.equal(pick([at(60, 0, 1)], 100, 3).state, 'none', 'unknown stars do not count');
  assert.equal(pick([at(60, 0, 1)], 100, 0).price, 60);
  assert.equal(pick([at(900, 5, 1)], 0, 5).price, 900, '0 = no limit');
});

test('without a key or with a failing search: calculated with the limit, marked as a guess', async () => {
  const none = await plan(EARLY, { hotels: null });
  assert.deepEqual([none.hotel.state, none.hotel.reason, none.hotel.price], ['guess', 'key', 150]);
  const broken = await plan(EARLY, { hotels: async () => { throw new SourceError('SerpApi', 'meldet Fehler 500'); } });
  assert.equal(broken.hotel.reason, 'failed');
  assert.match(broken.notes.join(), /Hotelpreise fehlen/);
  assert.equal(item(broken.options[0], 'Hotel').estimated, true);
});

test('town and country, also from places saved by older versions', () => {
  const read = p => { const { town, country } = readTrip(trip({ to: { ...HAMBURG, ...p } })).to; return [town, country]; };
  assert.deepEqual(read({ town: 'Hamburg', country: 'DE' }), ['Hamburg', 'DE']);
  assert.deepEqual(read({ detail: 'Somestreet 1, 20095 Hamburg, DE' }), ['Hamburg', 'DE']);
  assert.deepEqual(read({ town: { x: 1 }, country: 'xx', detail: 5 }), ['', '']);
});

test('no street and no company name ever reaches the hotel search', async () => {
  const services = await startServices();
  const src = createSources({ serpapiKey: 'x', urls: { transitous: services.url, osrm: services.url, serpapi: services.url } });
  const raw = { lat: HAMBURG.lat, lon: HAMBURG.lon, tz: HAMBURG.tz, country: 'DE' };
  const city = [{ name: 'Hamburg', adminLevel: 8, default: true }];
  const search = async to => {
    services.requests.length = 0;
    const p = await planTrip(readTrip(trip({ from, to, start: trip().start.replace('T13', 'T08') })), src, airports);
    return [p.hotel, services.requests.filter(r => r.query.engine === 'google_hotels').map(r => r.query.q)];
  };
  try {
    for (const place of [
      readPlace({ ...raw, type: 'PLACE', name: 'Firma Muster', street: 'Hofgasse', houseNumber: '12' }), // fresh, no town
      { ...HAMBURG, type: 'PLACE', name: 'Firma Muster', detail: 'Hofgasse 12, DE' }, // saved by an older version
      { ...HAMBURG, type: 'PLACE', name: 'Praxis Dr. Muster', detail: 'DE' },
      readPlace({ ...raw, type: 'PLACE', name: 'Praxis Dr. Muster' })
    ]) {
      const [hotel, asked] = await search(place);
      assert.deepEqual(asked, [], place.name);
      assert.equal(hotel.reason, 'town');
    }
    const [, asked] = await search(readPlace({ ...raw, type: 'PLACE', name: 'Firma Muster', street: 'Hofgasse', houseNumber: '12', areas: city }));
    assert.deepEqual(asked, ['Hotels in Hamburg, DE']);
    const [, again] = await search(readPlace({ ...raw, type: 'PLACE', name: 'Hamburg', areas: city }));
    assert.deepEqual(again, [], 'the same search comes from memory');
  } finally { await services.stop(); }
});

test('unusable hotels are skipped', () => {
  const [h] = fakeHotels();
  assert.ok(readHotel(h));
  for (const bad of [null, {}, { ...h, rate_per_night: null }, { ...h, gps_coordinates: null }, { ...h, type: 'vacation rental' }, { ...h, name: 5 }]) assert.equal(readHotel(bad), null);
});
