// Access to the outside services. Nothing else in the app talks to the internet.
// Keys never appear in error messages or logs.
import { zoneOf, isZone } from './time.js';

const REPO = 'https://github.com/DerKoller-eu/SpeedBooking';

export class SourceError extends Error {
  constructor(source, message, status) {
    super(message);
    this.source = source;
    this.status = status;
  }
}

// Runs at most `parallel` jobs at once and starts them at least `gap` ms apart
function queue(parallel, gap = 0) {
  let running = 0, last = 0;
  const waiting = [];
  const next = () => {
    if (running >= parallel || !waiting.length) return;
    running++;
    const { job, resolve, reject } = waiting.shift();
    const at = Math.max(Date.now(), last + gap);
    last = at;
    setTimeout(() => job().then(resolve, reject).finally(() => { running--; next(); }), at - Date.now());
  };
  return job => new Promise((resolve, reject) => { waiting.push({ job, resolve, reject }); next(); });
}

// Remembers answers for a while; identical requests in flight are shared
function cache(ttl, max = 500) {
  const map = new Map();
  return (key, load) => {
    const hit = map.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = load();
    map.delete(key);
    map.set(key, { value, until: Date.now() + ttl });
    if (map.size > max) map.delete(map.keys().next().value);
    value.catch(() => { if (map.get(key)?.value === value) map.delete(key); });
    return value;
  };
}

const HOUR = 3600000;
// Everything on rails, roads and water, but no planes: flights need check-in times and are handled separately
const TRANSIT = 'RAIL,COACH,BUS,TRAM,FERRY,FUNICULAR,AERIAL_LIFT,OTHER';

export function createSources({ version = 'dev', serpapiKey = '', urls = {} } = {}) {
  const base = {
    transitous: 'https://api.transitous.org',
    osrm: 'https://routing.openstreetmap.de/routed-car',
    serpapi: 'https://serpapi.com',
    ...urls
  };
  const agent = `SpeedBooking/${version} (+${REPO})`;
  const transitQueue = queue(3), roadQueue = queue(1, base.osrm.startsWith('https') ? 1000 : 0), flightQueue = queue(2);
  const geoCache = cache(24 * HOUR), roadCache = cache(24 * HOUR), transitCache = cache(HOUR / 4), flightCache = cache(6 * HOUR);

  async function get(source, url, timeout) {
    let res, body;
    try {
      res = await fetch(url, { headers: { 'User-Agent': agent, Accept: 'application/json' }, signal: AbortSignal.timeout(timeout) });
      body = await res.json().catch(() => null);
    } catch (err) {
      throw new SourceError(source, err.name === 'TimeoutError' ? 'antwortet nicht rechtzeitig' : 'ist nicht erreichbar');
    }
    return { status: res.status, ok: res.ok, body };
  }
  const query = (b, path, params) => {
    const u = new URL(b + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, String(v));
    return u;
  };

  // Addresses, places and stations; also for partial input
  function geocode(text) {
    const key = text.trim().toLowerCase();
    return geoCache(key, async () => {
      const r = await get('Transitous', query(base.transitous, '/api/v1/geocode', { text: text.trim(), language: 'de', numResults: 6 }), 8000);
      if (!r.ok || !Array.isArray(r.body)) throw new SourceError('Transitous', `meldet Fehler ${r.status}`, r.status);
      return r.body.map(readPlace).filter(Boolean);
    });
  }

  // Driving times between all points: [i][j] -> { min, km } or null if there is no road
  function roads(points) {
    const coords = points.map(p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    return roadCache(coords, () => roadQueue(async () => {
      const r = await get('OSRM', query(base.osrm, `/table/v1/driving/${coords}`, { annotations: 'duration,distance' }), 15000);
      if (r.body?.code !== 'Ok') throw new SourceError('OSRM', `meldet Fehler ${r.status}`, r.status);
      return r.body.durations.map((row, i) => row.map((s, j) => s == null ? null
        : { min: Math.round(s / 60), km: Math.round((r.body.distances?.[i]?.[j] ?? 0) / 1000) }));
    }));
  }

  // Timetable connections. drive = true also allows a car or taxi to and from the station.
  function transit({ from, to, time, arriveBy, drive = false, window = 7200 }) {
    const street = drive ? 'WALK,CAR_DROPOFF' : 'WALK';
    const url = query(base.transitous, '/api/v6/plan', {
      fromPlace: `${from.lat},${from.lon}`, toPlace: `${to.lat},${to.lon}`,
      time: new Date(time).toISOString(), arriveBy, searchWindow: window,
      transitModes: TRANSIT, preTransitModes: street, postTransitModes: street,
      maxPreTransitTime: 1800, maxPostTransitTime: 1800,
      detailedLegs: false, language: 'de'
    });
    return transitCache(url.search, () => transitQueue(async () => {
      const r = await get('Transitous', url, 25000);
      if (!r.ok) throw new SourceError('Transitous', `meldet Fehler ${r.status}`, r.status);
      return (r.body?.itineraries ?? []).map(readItinerary).filter(Boolean);
    }));
  }

  // One-way flights on one day between any of the given airports. date is local to the departure airport.
  function flights(fromCodes, toCodes, date) {
    const from = [...fromCodes].sort().join(','), to = [...toCodes].sort().join(',');
    return flightCache(`${from}|${to}|${date}`, () => flightQueue(async () => {
      const r = await get('SerpApi', query(base.serpapi, '/search.json', {
        engine: 'google_flights', type: 2, departure_id: from, arrival_id: to, outbound_date: date,
        stops: 2, sort_by: 5, currency: 'EUR', hl: 'de', gl: 'at', api_key: serpapiKey
      }), 40000);
      const error = r.body?.error;
      if (typeof error === 'string' && /hasn't returned any results|no results/i.test(error)) return [];
      if (r.status === 401) throw new SourceError('SerpApi', 'lehnt den Schlüssel ab', 401);
      if (r.status === 429) throw new SourceError('SerpApi', 'hat für diesen Monat keine freien Suchen mehr', 429);
      if (!r.ok || error) throw new SourceError('SerpApi', `meldet Fehler ${r.status}`, r.status);
      return [...(r.body?.best_flights ?? []), ...(r.body?.other_flights ?? [])].map(readFlight).filter(Boolean);
    }));
  }

  return { geocode, roads, transit, flights: serpapiKey ? flights : null };
}

const finite = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

export function readPlace(m) {
  if (!m || !finite(m.lat, m.lon) || typeof m.name !== 'string' || !m.name) return null;
  const areas = Array.isArray(m.areas) ? m.areas : [];
  const town = (areas.find(a => a.default) ?? areas.find(a => a.adminLevel >= 6 && a.adminLevel <= 8))?.name ?? '';
  const country = typeof m.country === 'string' ? m.country.toUpperCase() : '';
  const street = m.street ? `${m.street} ${m.houseNumber ?? ''}`.trim() : '';
  const name = m.type === 'ADDRESS' && m.houseNumber && !m.name.includes(m.houseNumber) ? `${m.name} ${m.houseNumber}` : m.name;
  const detail = [street && street !== name && street !== m.name ? street : '', [m.zip, town === name ? '' : town].filter(Boolean).join(' '), country]
    .filter(Boolean).join(', ');
  return { name, detail, type: m.type, lat: m.lat, lon: m.lon, tz: isZone(m.tz) ? m.tz : zoneOf(country, m.lon) };
}

export function readItinerary(it) {
  const legs = (it?.legs ?? []).map(l => ({
    mode: l.mode, start: Date.parse(l.startTime), end: Date.parse(l.endTime),
    from: l.from?.name ?? '', to: l.to?.name ?? '',
    line: l.displayName || l.routeShortName || l.tripShortName || '', cancelled: !!l.cancelled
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
    stops: parts.length - 1, via: (f.layovers ?? []).map(l => l.id).filter(Boolean),
    name: parts.map(p => p.flight_number).filter(Boolean).join(', ')
  };
}
