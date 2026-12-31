// Access to the outside services. Nothing else in the app talks to the internet.
// Keys never appear in error messages or logs.
import { DAY, zoneOf, isZone } from './time.js';

const REPO = 'https://github.com/DerKoller-eu/SpeedBooking';

export class SourceError extends Error {
  constructor(source, message, status) {
    super(message);
    this.source = source;
    this.status = status;
  }
}

// Nobody waits for the answer any more. Without a source, so the planner stops instead of working around it.
export class CancelledError extends Error {
  constructor() { super('Search cancelled'); }
}

// Runs at most `parallel` jobs at once and starts them at least `gap` ms apart
function queue(parallel, gap = 0) {
  let running = 0, last = 0;
  const waiting = [];
  const next = () => {
    if (running >= parallel || !waiting.length) return;
    running++;
    const { job, wanted, resolve, reject } = waiting.shift();
    const at = Math.max(Date.now(), last + gap);
    last = at;
    // Checked at the last moment: jobs can wait here for a while
    setTimeout(() => (wanted() ? job() : Promise.reject(new CancelledError())).then(resolve, reject).finally(() => { running--; next(); }), at - Date.now());
  };
  return (job, wanted = () => true) => new Promise((resolve, reject) => { waiting.push({ job, wanted, resolve, reject }); next(); });
}

// Remembers answers for a while; identical requests in flight are shared.
// `load` gets a function that tells whether anybody still wants the answer: one search may be cancelled while another waits for the same.
function cache(ttl, max = 500) {
  const map = new Map();
  return (key, load, signal) => {
    const hit = map.get(key);
    if (hit && hit.until > Date.now()) { hit.signals?.push(signal); return hit.value; }
    const signals = [signal], value = load(() => signals.some(s => !s?.aborted));
    clearTimeout(hit?.timer);
    map.delete(key);
    const drop = k => { clearTimeout(map.get(k)?.timer); map.delete(k); };
    // The timer: also gone from memory when nobody asks again
    const entry = { value, signals, until: Date.now() + ttl, timer: setTimeout(() => { if (map.get(key) === entry) map.delete(key); }, ttl).unref() };
    map.set(key, entry);
    if (map.size > max) drop(map.keys().next().value);
    value.catch(() => { if (map.get(key) === entry) drop(key); }).finally(() => { entry.signals = null; });
    return value;
  };
}

const HOUR = 3600000;
const MAX_BYTES = 10 * 1024 * 1024;

// Stops real requests once `max` were sent within 24 hours
function quota(source, max) {
  let sent = [];
  return () => {
    const now = Date.now();
    sent = sent.filter(t => t > now - 24 * HOUR);
    if (sent.length >= max) throw new SourceError(source, 'hat das Tageslimit dieser App erreicht, morgen geht es weiter');
    sent.push(now);
  };
}

async function readBody(res) {
  let size = 0;
  const chunks = [];
  for await (const c of res.body ?? []) {
    size += c.length;
    if (size > MAX_BYTES) throw Object.assign(new Error('too large'), { code: 'zu große Antwort' });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

// Everything on rails, roads and water, but no planes: flights need check-in times and are handled separately
const TRANSIT = 'RAIL,COACH,BUS,TRAM,FERRY,FUNICULAR,AERIAL_LIFT,OTHER';

export function createSources({ version = 'dev', serpapiKey = '', urls = {}, perDay = {} } = {}) {
  const base = {
    transitous: 'https://api.transitous.org',
    osrm: 'https://routing.openstreetmap.de/routed-car',
    serpapi: 'https://serpapi.com',
    ...urls
  };
  const agent = `SpeedBooking/${version} (+${REPO})`;
  const transitQueue = queue(3), roadQueue = queue(1, base.osrm.startsWith('https') ? 1000 : 0), serpQueue = queue(2);
  const geoCache = cache(24 * HOUR), roadCache = cache(24 * HOUR), transitCache = cache(HOUR / 4), flightCache = cache(6 * HOUR), hotelCache = cache(6 * HOUR);

  // Transitous wants to be asked first from 720 connections a day; SerpApi gives 250 searches a month for free
  const countTransit = quota('Transitous', perDay.transit ?? 500), countSerp = quota('SerpApi', perDay.serpapi ?? 40);

  async function get(source, url, timeout) {
    let res, body;
    try {
      res = await fetch(url, { headers: { 'User-Agent': agent, Accept: 'application/json' },
        redirect: 'error', // a redirect could carry the key or addresses to another host
        signal: AbortSignal.timeout(timeout) });
      body = await readBody(res);
    } catch (err) {
      const failure = new SourceError(source, err.name === 'TimeoutError' ? 'antwortet nicht rechtzeitig' : 'ist nicht erreichbar');
      // Such as ENOTFOUND, never the address
      failure.detail = /redirect/.test(err.cause?.message) ? 'Weiterleitung abgelehnt'
        : typeof err.code === 'string' ? err.code : err.cause?.code;
      throw failure;
    }
    return { status: res.status, ok: res.ok, body };
  }
  // Services can change their format; that is their error, not a crash of the app
  const read = (source, job) => {
    try { return job(); } catch (err) {
      if (err instanceof SourceError) throw err;
      throw new SourceError(source, 'liefert eine unerwartete Antwort');
    }
  };
  const query = (b, path, params) => {
    const u = new URL(b + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
    return u;
  };

  const geocodeUrl = text => query(base.transitous, '/api/v1/geocode', { text, language: 'de', numResults: 12 });
  const roadsUrl = points => query(base.osrm, `/table/v1/driving/${points.map(p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';')}`,
    { annotations: 'duration,distance' });
  function transitUrl({ from, to, time, arriveBy, drive = false, window = 7200 }) {
    // From home the car may go farther than a taxi at the destination. 'atDestination': no car at the end of the station.
    const end = side => {
      if (!drive) return ['WALK', 1800];
      if (drive === 'atDestination') return side === destination ? ['WALK,CAR_DROPOFF', 1800] : ['WALK', 900];
      return ['WALK,CAR_DROPOFF', drive === side ? 3600 : 1800];
    };
    const destination = arriveBy ? 'last' : 'first', [pre, preTime] = end('first'), [post, postTime] = end('last');
    return query(base.transitous, '/api/v6/plan', {
      fromPlace: `${from.lat},${from.lon}`, toPlace: `${to.lat},${to.lon}`,
      time: new Date(time).toISOString(), arriveBy, searchWindow: window,
      transitModes: TRANSIT, preTransitModes: pre, postTransitModes: post,
      maxPreTransitTime: preTime, maxPostTransitTime: postTime,
      detailedLegs: false, language: 'de'
    });
  }

  // Addresses, places and stations; also for partial input
  function geocode(text) {
    const key = text.trim().toLowerCase();
    return geoCache(key, async () => {
      const r = await get('Transitous', geocodeUrl(text.trim()), 8000);
      if (!r.ok || !Array.isArray(r.body)) throw new SourceError('Transitous', `meldet Fehler ${r.status}`, r.status);
      return read('Transitous', () => {
        // One address can have several entrances; one suggestion is enough
        const places = new Map();
        for (const p of r.body.map(readPlace)) if (p && !places.has(`${p.name}|${p.detail}`)) places.set(`${p.name}|${p.detail}`, p);
        return [...places.values()].slice(0, 6);
      });
    });
  }

  // Driving times between all points: [i][j] -> { min, km } or null if there is no road
  function roads(points, signal) {
    const url = roadsUrl(points);
    return roadCache(url.pathname, wanted => roadQueue(async () => {
      const r = await get('OSRM', url, 15000);
      if (r.body?.code !== 'Ok') throw new SourceError('OSRM', `meldet Fehler ${r.status}`, r.status);
      return read('OSRM', () => points.map((_, i) => points.map((_, j) => {
        const s = r.body.durations[i][j], m = r.body.distances[i][j];
        return Number.isFinite(s) && Number.isFinite(m) ? { min: Math.round(s / 60), km: Math.round(m / 1000) } : null;
      })));
    }, wanted), signal);
  }

  // Timetable connections. drive = 'first' or 'last' also allows a car or taxi to and from the station,
  // and says at which end home is.
  function transit(q, signal) {
    const url = transitUrl(q);
    return transitCache(url.search, wanted => transitQueue(async () => {
      countTransit();
      const r = await get('Transitous', url, 25000);
      if (!r.ok) throw new SourceError('Transitous', `meldet Fehler ${r.status}`, r.status);
      return read('Transitous', () => (r.body?.itineraries ?? []).map(readItinerary).filter(Boolean));
    }, wanted), signal);
  }

  // One search at SerpApi. Flights and hotels share the daily limit. No results = null.
  const serp = (params, wanted) => serpQueue(async () => {
    countSerp();
    const r = await get('SerpApi', query(base.serpapi, '/search.json', { currency: 'EUR', hl: 'de', gl: 'at', ...params, api_key: serpapiKey }), 40000);
    const error = r.body?.error;
    if (typeof error === 'string' && /hasn't returned any results|no results/i.test(error)) return null;
    if (r.status === 401) throw new SourceError('SerpApi', 'lehnt den Schlüssel ab', 401);
    if (r.status === 429) throw new SourceError('SerpApi', 'hat für diesen Monat keine freien Suchen mehr', 429);
    if (!r.ok || error) throw new SourceError('SerpApi', `meldet Fehler ${r.status}`, r.status);
    return r.body;
  }, wanted);

  // One-way flights on one day between any of the given airports. date is local to the departure airport.
  function flights(fromCodes, toCodes, date, signal) {
    const from = [...fromCodes].sort().join(','), to = [...toCodes].sort().join(',');
    return flightCache(`${from}|${to}|${date}`, async wanted => {
      const body = await serp({ engine: 'google_flights', type: 2, departure_id: from, arrival_id: to, outbound_date: date, stops: 2, sort_by: 5 }, wanted);
      return read('SerpApi', () => [...(body?.best_flights ?? []), ...(body?.other_flights ?? [])].map(readFlight).filter(Boolean));
    }, signal);
  }

  // Hotels in a town for one person, cheapest first. Only the town goes out, never the address.
  // The price limit is checked in costs.js, so the app can say what the cheapest one would cost.
  function hotels({ town, country, checkin, checkout, stars }) {
    const classes = stars > 1 ? [2, 3, 4, 5].filter(n => n >= stars).join(',') : undefined;
    return hotelCache(`${town}|${country}|${checkin}|${checkout}|${classes}`, async () => {
      const body = await serp({ engine: 'google_hotels', q: `Hotels in ${[town, country].filter(Boolean).join(', ')}`,
        check_in_date: checkin, check_out_date: checkout, adults: 1, sort_by: 3, hotel_class: classes });
      return read('SerpApi', () => (body?.properties ?? []).map(readHotel).filter(Boolean));
    });
  }

  // One small live request per service with fixed public places, past the cache.
  // The result may be shown and copied: it holds no key and nothing the user has searched for.
  async function check(now = Date.now()) {
    const vienna = { lat: 48.1852, lon: 16.3761 }, linz = { lat: 48.2903, lon: 14.2919 };
    const said = b => (typeof b?.error === 'string' ? b.error : typeof b?.message === 'string' ? b.message : '').slice(0, 160);
    const ask = async (name, source, url, timeout, summary) => {
      const began = Date.now();
      const result = (ok, message) => ({ name, ok, message, ms: Date.now() - began });
      try {
        if (url.pathname.endsWith('/plan')) countTransit();
        const r = await get(source, url, timeout);
        if (!r.ok) return result(false, [`Fehler ${r.status}`, source === 'SerpApi' ? '' : said(r.body)].filter(Boolean).join(': '));
        const good = summary(r.body);
        return result(!!good, good || 'Antwort hat ein unerwartetes Format');
      } catch (err) {
        if (!(err instanceof SourceError)) return result(false, 'Antwort hat ein unerwartetes Format');
        return result(false, [err.message, err.detail].filter(Boolean).join(', '));
      }
    };
    const count = (list, parse, text) => { const n = list.map(parse).filter(Boolean).length; return n && `${n} ${text}`; };
    return Promise.all([
      ask('Adressen', 'Transitous', geocodeUrl('Wien Hauptbahnhof'), 8000, b => count(b, readPlace, 'Treffer')),
      ask('Bahn und Öffis', 'Transitous', transitUrl({ from: vienna, to: linz, time: Math.ceil(now / DAY) * DAY + DAY / 2, arriveBy: true }), 25000,
        b => count(b.itineraries, readItinerary, 'Verbindungen')),
      ask('Bahn mit Auto zum Bahnhof', 'Transitous', transitUrl({ from: vienna, to: linz, time: Math.ceil(now / DAY) * DAY + DAY / 2, arriveBy: true, drive: 'first' }), 25000,
        b => count(b.itineraries, readItinerary, 'Verbindungen')),
      roadQueue(() => ask('Autofahrzeiten', 'OSRM', roadsUrl([vienna, linz]), 15000,
        b => (b.durations[0][1] > 0 && b.distances[0][1] > 0) && `Wien – Linz ${Math.round(b.durations[0][1] / 60)} Min.`)),
      // The account page does not count as a search
      serpapiKey
        ? ask('Flüge und Hotels', 'SerpApi', query(base.serpapi, '/account.json', { api_key: serpapiKey }), 15000,
          b => Number.isFinite(b.total_searches_left) && `Schlüssel gültig, noch ${b.total_searches_left} Suchen`)
        : { name: 'Flüge und Hotels', ok: null, message: 'Kein SerpApi-Schlüssel eingetragen', ms: 0 }
    ]);
  }

  // The same services for one search. Once `signal` is aborted, nothing new is asked.
  const forSearch = signal => {
    const guard = ask => (...args) => { if (signal.aborted) throw new CancelledError(); return ask(...args, signal); };
    return { ...all, roads: guard(roads), transit: guard(transit), flights: all.flights && guard(flights) };
  };
  const all = { geocode, roads, transit, flights: serpapiKey ? flights : null, hotels: serpapiKey ? hotels : null, check, forSearch };
  return all;
}

const finite = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

export function readPlace(m) {
  if (!m || !finite(m.lat, m.lon) || typeof m.name !== 'string' || !m.name) return null;
  const areas = Array.isArray(m.areas) ? m.areas.filter(Boolean) : [];
  const town = (areas.find(a => a.default) ?? areas.find(a => a.adminLevel >= 6 && a.adminLevel <= 8))?.name ?? '';
  const country = typeof m.country === 'string' ? m.country.toUpperCase() : '';
  const street = m.street ? `${m.street} ${m.houseNumber ?? ''}`.trim() : '';
  const name = m.type === 'ADDRESS' && m.houseNumber && !m.name.includes(m.houseNumber) ? `${m.name} ${m.houseNumber}` : m.name;
  const detail = [street && street !== name && street !== m.name ? street : '', [m.zip, town === name ? '' : town].filter(Boolean).join(' '), country]
    .filter(Boolean).join(', ');
  return { name, detail, town, country, type: m.type, lat: m.lat, lon: m.lon, tz: isZone(m.tz) ? m.tz : zoneOf(country, m.lon) };
}

const spot = p => (finite(p?.lat, p?.lon) ? { lat: p.lat, lon: p.lon } : null);

export function readItinerary(it) {
  const legs = (it?.legs ?? []).map(l => ({
    mode: l.mode, start: Date.parse(l.startTime), end: Date.parse(l.endTime),
    from: l.from?.name ?? '', to: l.to?.name ?? '',
    line: l.displayName || l.routeShortName || l.tripShortName || '', cancelled: !!l.cancelled,
    km: l.distance > 0 ? l.distance / 1000 : null, fromAt: spot(l.from), toAt: spot(l.to)
  }));
  const start = Date.parse(it?.startTime), end = Date.parse(it?.endTime);
  if (!legs.length || !(end > start) || legs.some(l => l.cancelled || !(l.end >= l.start))) return null;
  return { start, end, transfers: it.transfers ?? 0, legs };
}

export function readFlight(f) {
  const parts = f?.flights ?? [], first = parts[0], last = parts[parts.length - 1];
  const time = s => /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/.test(s ?? '') ? s.replace(/ (\d):/, ' 0$1:') : null;
  const dep = time(first?.departure_airport?.time);
  if (!dep || !(f.total_duration > 0)) return null;
  return {
    from: first.departure_airport.id, to: last.arrival_airport?.id,
    date: dep.slice(0, 10), time: dep.slice(11), min: f.total_duration,
    price: f.price > 0 ? f.price : null,
    stops: parts.length - 1, via: (f.layovers ?? []).map(l => l.id).filter(Boolean),
    name: parts.map(p => p.flight_number).filter(Boolean).join(', ')
  };
}

export function readHotel(h) {
  const price = h?.rate_per_night?.extracted_lowest, { latitude: lat, longitude: lon } = h?.gps_coordinates ?? {};
  if (!(price > 0) || !finite(lat, lon) || typeof h.name !== 'string' || (h.type && h.type !== 'hotel')) return null;
  return { name: h.name.slice(0, 120), price, lat, lon, stars: Number(h.extracted_hotel_class) || 0, rating: Number(h.overall_rating) || null };
}
