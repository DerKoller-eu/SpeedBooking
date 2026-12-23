// Finds and ranks door-to-door trips. Knows nothing about HTTP or the user interface;
// the data sources come in as `src` (see sources.js), so tests can replace them.
import { MIN, DAY, addDays, local, utc, zoneOf } from './time.js';
import { COSTS, chooseHotel, costsOf } from './costs.js';

export const DEFAULTS = {
  buffer: 30,          // minutes between arrival and appointment
  earliest: '05:00',   // earlier departures move to the evening before
  latest: '23:00',     // later returns move to the next morning
  checkin: 90,         // minutes at the airport before departure
  exit: 20,            // from landing to the airport exit
  parking: 10,         // from the car park to the terminal
  taxiWait: 5,
  stationMaxMin: 75,   // longest drive from home to a station; the timetable service itself looks up to 60
  stationWalk: 5,      // between the car and the platform
  perChange: 10,       // with the car: minutes one change less is worth
  rental: 20,          // picking up or returning a rental car
  taxiMaxKm: 60,       // beyond this a rental car replaces the taxi
  pauseEvery: 150, pause: 15, // breaks when driving yourself
  evening: '20:00',    // arrival when travelling the day before
  morning: '08:00'     // departure when staying another night
};

const DETOUR = 1.3; // tracks compared to the straight line
const RADIUS = 300, PER_SIDE = 6, MIN_FLIGHT_KM = 250;

export function crow(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin((b.lat - a.lat) * r / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}

// Large airports count as closer because they have more connections
export function nearAirports(list, p, n = PER_SIDE) {
  return list.map(x => ({ ...x, crow: crow(p, x) })).filter(x => x.crow <= RADIUS)
    .sort((a, b) => a.crow * (a.large ? 0.6 : 1) - b.crow * (b.large ? 0.6 : 1)).slice(0, n)
    .map(x => ({ ...x, tz: zoneOf(x.country, x.lon) })).filter(x => x.tz);
}

// Rough driving time from the straight-line distance, only if the road service fails
function guessRoad(a, b) {
  const km = Math.round(crow(a, b) * 1.3 + 1);
  return { km, min: Math.round(km < 30 ? km * 1.5 + 3 : km / 85 * 60 + 15) };
}

const flightGuess = km => Math.round(km / 750 * 60 + 35);
const sum = steps => steps.reduce((a, s) => a + s.min, 0);
const step = (kind, min, text, extra = {}) => ({ kind, min, text, estimated: true, ...extra });
const mirror = steps => [...steps].reverse();

// Gives a list of steps without gaps their clock times
function timed(steps, start) {
  let t = start;
  return steps.map(s => { const r = { ...s, start: t, end: t + s.min * MIN }; t = r.end; return r; });
}

export async function planTrip({ from, to, start, end }, src, airports, config = {}, now = Date.now()) {
  const C = { ...DEFAULTS, ...COSTS, ...config };
  const S = utc(start.slice(0, 10), start.slice(11, 16), to.tz);
  const E = utc(end.slice(0, 10), end.slice(11, 16), to.tz);
  const D = S - C.buffer * MIN; // latest arrival at the destination
  const notes = [], options = [];
  const noteOnce = text => { if (!notes.includes(text)) notes.push(text); };
  const failed = (err, what) => {
    if (!err.source) throw err;
    noteOnce(`${what}: ${err.source} ${err.message}.`);
  };

  const homeAt = (ms, time, plus = 0) => utc(addDays(local(ms, from.tz).date, plus), time, from.tz);
  // Latest arrival when travelling the day before, earliest departure when staying another night
  const dayBefore = utc(addDays(local(S, to.tz).date, -1), '22:00', to.tz);
  const nextDay = time => utc(addDays(local(E, to.tz).date, 1), time, to.tz);
  const tooEarly = dep => dep < homeAt(D, C.earliest);
  const tooLate = arr => arr > homeAt(E, C.latest);

  // --- Roads -----------------------------------------------------------
  const distance = crow(from, to);
  const useAir = distance >= MIN_FLIGHT_KM;
  const homePorts = useAir ? nearAirports(airports, from) : [];
  const destPorts = useAir ? nearAirports(airports, to) : [];
  const points = [from, to, ...homePorts, ...destPorts];
  let table;
  try {
    table = await src.roads(points);
  } catch (err) {
    failed(err, 'Autofahrzeiten sind nur grob geschätzt');
    table = points.map(a => points.map(b => guessRoad(a, b)));
  }
  const road = (a, b) => table[points.indexOf(a)]?.[points.indexOf(b)] ?? null;

  // --- Own car ---------------------------------------------------------
  const drive = (a, b) => {
    const r = road(a, b);
    if (!r) return null;
    const breaks = Math.floor(Math.max(0, r.min - 1) / C.pauseEvery) * C.pause;
    return [step('car', r.min + breaks, `Auto, ${r.km} km`, { km: r.km, note: breaks ? `inklusive ${breaks} Min. Pausen` : '' })];
  };
  const carOut = drive(from, to), carBack = drive(to, from);
  if (carOut && carBack) {
    options.push(finish('car', 'Auto', flexible(carOut, 'out'), flexible(carBack, 'back')));
  }

  // Trips without a timetable: fit them around the appointment
  function flexible(steps, way) {
    const ms = sum(steps) * MIN;
    if (way === 'out') {
      let dep = D - ms, night = false;
      if (tooEarly(dep)) { night = true; dep = utc(addDays(local(S, to.tz).date, -1), C.evening, to.tz) - ms; }
      return { steps: timed(steps, dep), wait: 0, night };
    }
    let dep = E, night = false;
    if (tooLate(dep + ms)) { night = true; dep = nextDay(C.morning); }
    return { steps: timed(steps, dep), wait: 0, night };
  }

  // --- Trains and buses ------------------------------------------------
  // byCar: with a car between home and the station. The own car has to be picked up where it was parked, so
  // both ways then use the same station. Only if there is no such connection the trip needs a taxi.
  async function publicTransport(byCar) {
    const minutes = (a, b) => Math.round((b - a) / MIN), length = i => minutes(i.start, i.end);
    const rate = (list, value) => list.map(it => ({ it, value: value(it) }));
    const plain = async (way, time, window) => {
      const list = await src.transit(way === 'out'
        ? { from, to, time, arriveBy: true, drive: byCar && 'first', window }
        : { from: to, to: from, time, arriveBy: false, drive: byCar && 'last', window });
      return byCar ? driveThrough(list, way) : list;
    };
    const out = async ask => {
      const same = (await ask('out', D, 7200)).filter(i => i.end <= D), fits = same.filter(i => !tooEarly(i.start));
      if (fits.length) return rate(fits, i => minutes(i.start, D)).map(x => ({ ...x, wait: minutes(x.it.end, D), night: false }));
      const eve = (await ask('out', dayBefore, 14400)).filter(i => i.end <= dayBefore);
      return (eve.length ? rate(eve, length) : rate(same, i => minutes(i.start, D)))
        .map(x => ({ ...x, wait: 0, night: local(x.it.end, to.tz).date < local(S, to.tz).date }));
    };
    const back = async ask => {
      const same = (await ask('back', E, 7200)).filter(i => i.start >= E), fits = same.filter(i => !tooLate(i.end));
      if (fits.length) return rate(fits, i => minutes(E, i.end)).map(x => ({ ...x, wait: minutes(E, x.it.start), night: false }));
      const next = (await ask('back', nextDay('07:00'), 14400)).filter(i => i.start >= nextDay('07:00'));
      return (next.length ? rate(next, length) : rate(same, i => minutes(E, i.end)))
        .map(x => ({ ...x, wait: 0, night: local(x.it.start, to.tz).date > local(E, to.tz).date }));
    };
    // Nobody gets out of the car for a bus to the train, unless that saves a lot of time
    const effort = x => x.value + (byCar ? (x.it.legs.filter(isRide).length - 1) * C.perChange : 0);
    const least = list => list.reduce((a, b) => (!a || effort(b) < effort(a) ? b : a), null);
    const pair = (outs, backs, fits) => {
      let best = null, v = Infinity;
      for (const o of outs) for (const b of backs) if (fits(o, b) && effort(o) + effort(b) < v) { v = effort(o) + effort(b); best = { o, b }; }
      return best && { ...best, v };
    };
    const together = (o, b) => !byCar || sameStation(o.it.station, b.it.station);

    const [outs, backs] = await Promise.all([out(plain), back(plain)]);
    if (!outs.length || !backs.length) return null;
    let found = pair(outs, backs, together), ownCar = true;
    if (!found) {
      // Search the other way once more, for exactly the station where the car would be
      const [x, y] = [least(outs), least(backs)];
      const retry = async (way, spot) => (spot?.park ? (way === 'out' ? out : back)(fromStation(spot)).catch(err => { if (!err.source) throw err; return []; }) : []);
      const [moreBacks, moreOuts] = await Promise.all([retry('back', x.it), retry('out', y.it)]);
      found = [pair([x], moreBacks, together), pair(moreOuts, [y], together)].filter(Boolean).sort((p, q) => p.v - q.v)[0];
      if (!found) { ownCar = false; found = pair(outs, backs, () => true); }
    }
    const { o, b } = found, home = ownCar ? 'car' : 'taxi';
    const O = { steps: transitSteps(o.it, from, to, 'first', home), wait: o.wait, night: o.night };
    const B = { steps: transitSteps(b.it, to, from, 'last', home), wait: b.wait, night: b.night };
    const main = [...o.it.legs, ...b.it.legs].filter(isRide)
      .reduce((a, l) => (!a || l.end - l.start > a.end - a.start ? l : a), null);
    if (!main) return null;
    const type = ['BUS', 'COACH'].includes(main.mode) ? 'bus' : 'train';
    return finish(type, type === 'bus' ? 'Bus' : 'Bahn', O, B, { rides: [{ label: type === 'bus' ? 'Bus' : 'Bahn', km: distance * DETOUR, times: 2 }] });
  }

  // The part by car between home and the platform. r = { min, km } from the road service
  const carThere = (r, platform, name) => {
    const arrive = platform - C.stationWalk * MIN, start = arrive - r.min * MIN;
    return [{ mode: 'CAR', start, end: arrive, from: 'START', to: name, km: r.km, line: '' }, { mode: 'PARK', start: arrive, end: platform, from: '', to: '', line: '' }];
  };
  const carHome = (r, platform, name) => {
    const leave = platform + C.stationWalk * MIN;
    return [{ mode: 'PARK', start: platform, end: leave, from: '', to: '', line: '' }, { mode: 'CAR', start: leave, end: leave + r.min * MIN, from: name, to: 'END', km: r.km, line: '' }];
  };

  // Connections between the destination and the station where the car of `it` is parked
  const fromStation = ({ station, park }) => async (way, time, window) => {
    const p = { lat: station.lat, lon: station.lon };
    const list = await src.transit(way === 'out'
      ? { from: p, to, time, arriveBy: true, drive: 'atDestination', window }
      : { from: to, to: p, time, arriveBy: false, drive: 'atDestination', window });
    return list.filter(it => it.legs.some(isRide)).map(it => {
      const car = way === 'out' ? carThere(park.there, it.start, station.name) : carHome(park.home, it.end, station.name);
      const legs = it.legs.map(l => ({ ...l, from: way === 'out' && l.from === 'START' ? station.name : l.from, to: way === 'back' && l.to === 'END' ? station.name : l.to }));
      return way === 'out' ? { ...it, station, park, start: car[0].start, legs: [...car, ...legs] } : { ...it, station, park, end: car[1].end, legs: [...legs, ...car] };
    });
  };

  // Who already sits in the car can drive on to a later station of the same connection. Gives every
  // sensible variant of each connection: car straight to one of its stations, then on by train.
  async function driveThrough(list, way) {
    const first = way === 'out', stations = [];
    const rides = it => { const r = it.legs.filter(isRide); return first ? r : r.reverse(); };
    const stop = l => (first ? l.fromAt && { ...l.fromAt, name: l.from } : l.toAt && { ...l.toAt, name: l.to });
    const known = p => stations.findIndex(q => crow(p, q) < 0.3);
    const usesCar = it => {
      const legs = first ? it.legs : [...it.legs].reverse();
      return legs.slice(0, legs.findIndex(isRide)).some(l => l.mode !== 'WALK');
    };
    const cars = new Set(list.filter(it => it.legs.some(isRide) && usesCar(it)));
    for (const it of cars) for (const l of rides(it)) {
      const p = stop(l);
      if (p && crow(from, p) <= 100 && known(p) < 0 && stations.length < 24) stations.push(p);
    }
    let times = null;
    if (stations.length) {
      try { times = await src.roads([from, ...stations]); } catch (err) { if (!err.source) throw err; }
    }
    return list.flatMap(it => {
      if (!cars.has(it)) return [{ ...it, station: null }];
      const variants = !times ? [] : rides(it).flatMap(ride => {
        const p = stop(ride), i = p ? known(p) + 1 : 0;
        const park = i && times[0][i] && times[i][0] && { there: times[0][i], home: times[i][0] };
        if (!park || Math.max(park.there.min, park.home.min) > C.stationMaxMin) return [];
        const at = it.legs.indexOf(ride);
        if (first) {
          const car = carThere(park.there, ride.start, p.name);
          return [{ ...it, station: p, park, start: car[0].start, legs: [...car, ...it.legs.slice(at)] }];
        }
        const car = carHome(park.home, ride.end, p.name);
        return [{ ...it, station: p, park, end: car[1].end, legs: [...it.legs.slice(0, at + 1), ...car] }];
      });
      return variants.length ? variants : [{ ...it, station: stop(rides(it)[0]) ?? UNKNOWN }];
    });
  }

  const walkJob = publicTransport(false).catch(err => { failed(err, 'Bahn und Öffis fehlen'); return null; });
  // The variant with a car to the station is an extra; if it fails the plain one is enough
  const driveJob = publicTransport(true).catch(err => { if (!err.source) throw err; return null; });
  const [walk, viaCar] = await Promise.all([walkJob, driveJob]);
  if (walk) options.push(walk);
  if (viaCar && [...viaCar.out.steps, ...viaCar.back.steps].some(s => s.kind === 'car' || s.kind === 'taxi')
    && (!walk || viaCar.total <= walk.total - 10)) {
    viaCar.id += '-drive';
    const own = [...viaCar.out.steps, ...viaCar.back.steps].some(s => s.kind === 'car');
    viaCar.title += own ? ' mit Auto zum Bahnhof' : ' mit Taxi zum Bahnhof';
    options.push(viaCar);
  }
  if (!walk && !viaCar && !notes.some(n => n.startsWith('Bahn'))) {
    noteOnce('Bahn und Öffis: Für diese Tage wurde keine Verbindung gefunden. Fahrpläne reichen oft nur einige Wochen voraus.');
  }

  // --- Flights ---------------------------------------------------------
  const toAirport = p => {
    const r = road(from, p);
    return r && [step('car', r.min, `Auto zum Flughafen ${p.code}, ${r.km} km`, { km: r.km }), step('wait', C.parking, 'Parken und Weg zum Terminal')];
  };
  const homeFrom = p => {
    const r = road(p, from);
    return r && [step('wait', C.parking, 'Weg zum Parkplatz'), step('car', r.min, `Auto nach Hause, ${r.km} km`, { km: r.km })];
  };
  // Taxi nearby, rental car farther out; way 'out' = airport to destination
  const lastMile = (p, way) => {
    const r = way === 'out' ? road(p, to) : road(to, p);
    if (!r) return null;
    const rental = r.km > C.taxiMaxKm;
    const goal = way === 'out' ? 'zum Ziel' : `zum Flughafen ${p.code}`;
    const ride = step(rental ? 'rental' : 'taxi', r.min, `${rental ? 'Mietwagen' : 'Taxi'} ${goal}, ${r.km} km`, { km: r.km });
    const extra = step('wait', rental ? C.rental : C.taxiWait, rental ? (way === 'out' ? 'Mietwagen abholen' : 'Mietwagen zurückgeben') : 'Auf das Taxi warten');
    return way === 'out' || !rental ? [extra, ride] : [ride, extra];
  };

  const ground = Math.min(...options.map(o => o.out.min), Infinity);
  const pairs = [];
  for (const a of homePorts) for (const b of destPorts) {
    if (a.code === b.code || crow(a, b) < 200) continue;
    const way = { access: toAirport(a), last: lastMile(b, 'out'), home: homeFrom(a), first: lastMile(b, 'back') };
    if (!way.access || !way.last || !way.home || !way.first) continue;
    const air = flightGuess(crow(a, b));
    const est = sum(way.access) + C.checkin + air + C.exit + sum(way.last);
    if (est <= ground * 1.25) pairs.push({ a, b, ...way, air, est });
  }
  pairs.sort((x, y) => x.est - y.est);

  const hints = [];
  let cheaperFlights = null; // set by searchFlights
  if (useAir && !src.flights) {
    for (const p of pairs.filter(p => p.a.large && p.b.large).slice(0, 3)) {
      hints.push({ from: p.a.code, to: p.b.code, fromName: p.a.name, toName: p.b.name, min: p.est });
    }
  } else if (pairs.length) {
    try {
      const found = await searchFlights(pairs.slice(0, 9));
      options.push(...found);
      if (!found.length) noteOnce('Flug: Zu diesem Termin wurde kein passender Hin- und Rückflug gefunden.');
    } catch (err) {
      failed(err, 'Flüge fehlen');
    }
  }

  async function searchFlights(list) {
    const codes = (key, max = 4) => [...new Set(list.map(p => p[key].code))].slice(0, max);
    const A = codes('a'), B = codes('b');
    const byCode = new Map(list.map(p => [`${p.a.code}-${p.b.code}`, p]));
    const today = local(now, from.tz).date;
    const search = (x, y, date) => (date < today ? [] : src.flights(x, y, date));

    // All fitting flights of one day: per airport pair the fastest and the cheapest.
    // value: minutes that count for the ranking
    const pick = (flights, way, fits, value) => {
      const best = new Map(), cheap = new Map();
      const cheaper = (c, d) => c.f.price - d.f.price || value(c) - value(d);
      for (const f of flights) {
        const key = way === 'out' ? `${f.from}-${f.to}` : `${f.to}-${f.from}`, p = byCode.get(key);
        if (!p) continue;
        const dep = utc(f.date, f.time, (way === 'out' ? p.a : p.b).tz), arr = dep + f.min * MIN;
        const before = way === 'out' ? p.access : p.first, after = way === 'out' ? p.last : p.home;
        const c = { f, p, dep, arr, start: dep - (C.checkin + sum(before)) * MIN, end: arr + (C.exit + sum(after)) * MIN };
        if (!fits(c)) continue;
        if (!best.has(key) || value(c) < value(best.get(key))) best.set(key, c);
        if (f.price && (!cheap.has(key) || cheaper(c, cheap.get(key)) < 0)) cheap.set(key, c);
      }
      return { best, cheap, size: best.size };
    };
    const length = c => c.end - c.start;
    const day = local(D, to.tz).date, lastDay = local(E, to.tz).date;
    const [outs, backs] = await Promise.all([
      (async () => {
        const same = pick(await search(A, B, day), 'out', c => c.end <= D && !tooEarly(c.start), c => D - c.start);
        if (same.size) return { ...same, night: false };
        return { ...pick(await search(A, B, addDays(day, -1)), 'out', c => c.end <= dayBefore + 2 * 60 * MIN, length), night: true };
      })(),
      (async () => {
        const same = pick(await search(B, A, lastDay), 'back', c => c.start >= E && !tooLate(c.end), c => c.end - E);
        if (same.size) return { ...same, night: false };
        const earliest = nextDay('05:00');
        return { ...pick(await search(B, A, addDays(lastDay, 1)), 'back', c => c.start >= earliest, length), night: true };
      })()
    ]);

    const combine = kind => [...outs[kind].keys()].filter(k => backs[kind].has(k)).map(k => ({ k, o: outs[kind].get(k), b: backs[kind].get(k) }));
    const both = (x, f) => f(x.o) + f(x.b), price = x => (x.o.f.price && x.b.f.price ? both(x, c => c.f.price) : Infinity);
    const combos = combine('best').sort((x, y) => both(x, length) - both(y, length)).slice(0, 3);
    const build = list => Promise.all(list.map(({ o, b, suffix }) => flightOption(o, b, outs.night, backs.night, suffix)));
    // Slower but clearly cheaper flights only matter for the costs
    cheaperFlights = () => build(combine('cheap').sort((x, y) => price(x) - price(y) || both(x, length) - both(y, length))
      .filter(x => price(x) + 20 <= Math.min(...combos.map(price))).slice(0, 2)
      .map(x => ({ ...x, suffix: combos.some(y => y.k === x.k) ? ', günstiger' : '' })));
    return build(combos);
  }

  async function flightOption(o, b, nightOut, nightBack, suffix = '') {
    const { p } = o;
    // Trains and buses between airport and destination for exactly these flights
    const exitAt = o.arr + C.exit * MIN, gateAt = b.dep - C.checkin * MIN;
    const ask = q => src.transit(q).catch(err => { if (!err.source) throw err; return []; });
    const [toList, fromList] = await Promise.all([
      ask({ from: p.b, to, time: exitAt, arriveBy: false }),
      ask({ from: to, to: p.b, time: gateAt, arriveBy: true })
    ]);
    const deadline = nightOut ? Infinity : D, earliest = nightBack ? 0 : E;
    const pubOut = toList.filter(i => i.start >= exitAt && i.end <= deadline).sort((x, y) => x.end - y.end)[0];
    const pubBack = fromList.filter(i => i.end <= gateAt && i.start >= earliest).sort((x, y) => y.start - x.start)[0];

    const roadOut = sum(p.last), roadBack = sum(p.first);
    const minOut = pubOut ? Math.round((pubOut.end - exitAt) / MIN) : Infinity;
    const minBack = pubBack ? Math.round((gateAt - pubBack.start) / MIN) : Infinity;
    let usePubOut = minOut < roadOut, usePubBack = minBack < roadBack;
    // A rental car has to come back to the airport, so both ways are decided together
    if (p.last.some(s => s.kind === 'rental')) usePubOut = usePubBack = minOut + minBack < roadOut + roadBack;

    const flight = (c, x, y) => ({
      kind: 'plane', min: c.f.min, start: c.dep, end: c.arr, estimated: false, price: c.f.price,
      text: `Flug ${x.code} – ${y.code}`, note: [`${x.name} – ${y.name}`, c.f.name, c.f.stops ? `Umstieg ${c.f.via.join(', ')}` : 'ohne Umstieg'].filter(Boolean).join(', ')
    });
    const lead = timed([...p.access, step('wait', C.checkin, 'Check-in und Kontrolle')], o.start);
    const outSteps = [...lead, flight(o, p.a, p.b),
      ...timed([step('wait', C.exit, 'Aussteigen und Gepäck')], o.arr),
      ...(usePubOut ? withGap(exitAt, transitSteps(pubOut, p.b, to)) : timed(p.last, exitAt))];
    const firstPart = usePubBack
      ? (() => { const s = transitSteps(pubBack, to, p.b); return [...s, ...gap(s[s.length - 1].end, gateAt)]; })()
      : timed(p.first, b.start);
    const backSteps = [...firstPart, ...timed([step('wait', C.checkin, 'Check-in und Kontrolle')], gateAt),
      flight(b, p.b, p.a), ...timed([step('wait', C.exit, 'Aussteigen und Gepäck'), ...p.home], b.arr)];

    const alternatives = [];
    const other = (used, pub, roadMin, name) => (used ? alternatives.push(`${name}: ${roadLabel(p)} ${roadMin} Min.`)
      : Number.isFinite(pub) && alternatives.push(`${name}: Bahn/Öffis ${pub} Min.`));
    other(usePubOut, minOut, roadOut, `${p.b.code} zum Ziel`);
    other(usePubBack, minBack, roadBack, `Ziel nach ${p.b.code}`);

    const rides = usePubOut + usePubBack ? [{ label: `Öffis am Zielort, ${usePubOut + usePubBack}×`, km: crow(p.b, to) * DETOUR, times: usePubOut + usePubBack }] : [];
    return finish('plane', `Flug ${p.a.code} – ${p.b.code}${suffix}`,
      { steps: outSteps, wait: nightOut ? 0 : Math.max(0, Math.round((D - outSteps[outSteps.length - 1].end) / MIN)), night: nightOut },
      { steps: backSteps, wait: nightBack ? 0 : Math.max(0, Math.round((backSteps[0].start - E) / MIN)), night: nightBack }, { alternatives, rides });
  }

  // --- Result ----------------------------------------------------------
  function finish(type, title, out, back, { alternatives = [], rides = [] } = {}) {
    const direction = x => {
      const dep = x.steps[0].start, arr = x.steps[x.steps.length - 1].end;
      return { dep, arr, min: Math.round((arr - dep) / MIN), wait: x.wait, night: x.night, steps: x.steps };
    };
    const o = direction(out), b = direction(back);
    const stay = { checkin: local(o.arr, to.tz).date, checkout: local(b.dep, to.tz).date };
    return {
      id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), type, title, out: o, back: b,
      total: o.min + o.wait + b.min + b.wait, nights: Math.max(0, Math.round((Date.parse(stay.checkout) - Date.parse(stay.checkin)) / DAY)), stay, alternatives, rides
    };
  }

  options.sort((a, b) => a.total - b.total || a.nights - b.nights);
  const possible = options.filter(o => o.out.dep >= now);
  if (possible.length < options.length) {
    const gone = options.filter(o => o.out.dep < now).map(o => o.title).join(', ');
    noteOnce(`Zu knapp: Für ${gone} hättest du schon losfahren müssen.`);
  }

  // --- Costs -----------------------------------------------------------
  // Only on request, because the hotel search uses up a paid quota. The flight fares came with the flight times.
  async function costs() {
    const own = [];
    const cheap = (await cheaperFlights?.() ?? []).filter(o => o.out.dep >= now);
    const all = [...possible, ...cheap];
    const hotel = await findHotel(all.filter(o => o.nights), own);
    return { options: all.map(o => ({ ...o, costs: costsOf(o, { hotel }, C) })), hotel, notes: own };
  }

  // One search is enough: the stay most routes need. Other nights are calculated with the same price.
  async function findHotel(staying, own) {
    if (!staying.length) return null;
    const key = o => `${o.stay.checkin} ${o.stay.checkout}`, count = k => staying.filter(o => key(o) === k).length;
    const { stay } = staying.reduce((a, b) => (count(key(b)) > count(key(a)) ? b : a));
    const base = { ...stay, max: C.hotelMax, stars: C.hotelStars };
    const guess = { ...base, state: 'guess', price: C.hotelMax || C.hotelGuess };
    if (!src.hotels) return { ...guess, reason: 'key' };
    if (!to.town) return { ...guess, reason: 'town' };
    try {
      const list = await src.hotels({ town: to.town, country: to.country, ...stay, stars: C.hotelStars });
      const { stars, ...found } = chooseHotel(list, C, h => crow(to, h));
      return { ...base, ...found, class: stars };
    } catch (err) {
      if (!err.source) throw err;
      own.push(`Hotelpreise fehlen: ${err.source} ${err.message}.`);
      return { ...guess, reason: 'failed' };
    }
  }

  return { options: possible, hints, notes, zones: { from: from.tz, to: to.tz }, arriveBy: D, start: S, end: E, costs };
}

const roadLabel = p => (p.last.some(s => s.kind === 'rental') ? 'Mietwagen' : 'Taxi');
const STREET = new Set(['WALK', 'BIKE', 'RENTAL', 'CAR', 'CAR_PARKING', 'CAR_DROPOFF', 'ODM', 'RIDE_SHARING', 'FLEX', 'PARK']);
const isRide = l => !STREET.has(l.mode);
const UNKNOWN = {}; // a car is needed, but nobody knows where it would be parked
// null = no car at home. Large stations have several stops and spellings, but the next underground stop is another station.
const sameStation = (a, b) => a === b ? a !== UNKNOWN : !!a && !!b && a !== UNKNOWN && b !== UNKNOWN && crow(a, b) < (a.name === b.name ? 1 : 0.5);
const NAMES = {
  BUS: 'Bus', COACH: 'Fernbus', TRAM: 'Straßenbahn', SUBWAY: 'U-Bahn', SUBURBAN: 'S-Bahn', FERRY: 'Fähre',
  FUNICULAR: 'Standseilbahn', AERIAL_LIFT: 'Seilbahn', OTHER: 'Öffis'
};
const gap = (from, to, text = 'Warten') => (to - from >= MIN
  ? [{ kind: 'wait', min: Math.round((to - from) / MIN), start: from, end: to, text, estimated: false }] : []);
const withGap = (from, steps) => [...gap(from, steps[0].start), ...steps];

// Timetable legs -> steps, with waiting times in between. homeLeg: at which end ('first', 'last') home is,
// homeBy: 'car' for the own car there, otherwise 'taxi'
function transitSteps(it, from, to, homeLeg, homeBy = 'taxi') {
  const { legs } = it, steps = [];
  const firstRide = legs.findIndex(isRide), lastRide = legs.findLastIndex(isRide);
  // Drop-off points have no name; then the end of the following walk says where it goes
  const goal = i => {
    const name = legs[i].to || legs[i + 1]?.to || '';
    return name === 'END' || !name ? to.name : name === 'START' ? from.name : name;
  };
  legs.forEach((l, i) => {
    const min = Math.round((l.end - l.start) / MIN), last = steps.at(-1);
    const base = { min, start: l.start, end: l.end, estimated: !isRide(l) };
    const km = Math.max(1, Math.round(l.km ?? min * 0.7));
    if (l.mode === 'WALK' && i > firstRide && i < lastRide && min <= 7) {
      // A short walk between two rides is part of changing trains
      steps.push({ ...base, kind: 'wait', text: `Umsteigen in ${goal(i)}`, estimated: false });
      return;
    }
    if (last && l.start - last.end >= MIN) {
      if (last.kind === 'wait') Object.assign(last, { end: l.start, min: Math.round((l.start - last.start) / MIN) });
      else steps.push(...gap(last.end, l.start, i > firstRide && isRide(l) ? 'Umsteigen' : 'Warten'));
    }
    if (l.mode === 'PARK') {
      steps.push({ ...base, kind: 'wait', text: i < firstRide ? (homeBy === 'car' ? 'Parken und Weg zum Bahnsteig' : 'Weg zum Bahnsteig') : `Weg zum ${homeBy === 'car' ? 'Auto' : 'Taxi'}` });
    } else if (l.mode === 'WALK') {
      if (min >= 1 || !steps.length) steps.push({ ...base, kind: 'walk', text: `Zu Fuß bis ${goal(i)}` });
    } else if (!isRide(l)) {
      const home = homeLeg === 'first' ? i < firstRide : homeLeg === 'last' && i > lastRide;
      const own = home && homeBy === 'car';
      steps.push({ ...base, km, kind: own ? 'car' : 'taxi', text: `${own ? 'Auto' : 'Taxi'} bis ${goal(i)}` });
    } else {
      steps.push({ ...base, kind: ['BUS', 'COACH'].includes(l.mode) ? 'bus' : 'train',
        text: `${l.from} – ${l.to}`, note: l.line || NAMES[l.mode] || 'Zug' });
    }
  });
  return steps;
}
