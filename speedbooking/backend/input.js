// Checks everything that comes in from the app options and the browser.
import { DAY, isZone, utc } from './time.js';

export class InputError extends Error {}

const whole = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
const amount = (v, hi) => (Number.isFinite(v) && v >= 0 && v <= hi ? v : undefined);
const clock = v => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined);

// Host name of the Cloudflared app for Home Assistant (github.com/homeassistant-apps/app-cloudflared)
const TUNNEL_APP = '9074a9fa-cloudflared';

export function readConfig(o) {
  const planner = {
    buffer: whole(o.appointment_buffer, 0, 240),
    checkin: whole(o.airport_checkin, 0, 300),
    earliest: clock(o.earliest_departure),
    latest: clock(o.latest_return),
    hotelMax: whole(o.hotel_max_price, 0, 2000),
    hotelStars: whole(o.hotel_min_stars, 0, 5),
    kmRate: amount(o.mileage_rate, 5),
    kmPassenger: amount(o.mileage_passenger, 5),
    railKm: amount(o.rail_price_per_km, 5)
  };
  return {
    serpapiKey: typeof o.serpapi_key === 'string' ? o.serpapi_key.trim() : '',
    password: typeof o.external_password === 'string' ? o.external_password : '',
    tunnelApp: typeof o.tunnel_app === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(o.tunnel_app.trim()) ? o.tunnel_app.trim() : TUNNEL_APP,
    planner: Object.fromEntries(Object.entries(planner).filter(([, v]) => v !== undefined))
  };
}

// Town and country for the hotel search. The town goes to an outside service, so it is only taken
// from where no street or company name can be: `town` comes from the areas in readPlace. Places saved by versions
// before 202612231000 lack it; there only "8010 Graz" with a postcode counts. In doubt it stays empty.
function region(p) {
  const parts = typeof p.detail === 'string' ? p.detail.slice(0, 300).split(', ') : [];
  const last = /^[A-Z]{2}$/.test(parts.at(-1)) ? parts.pop() : '';
  const town = typeof p.town === 'string' ? p.town : /^\d{4,5} (\D+)$/.exec(parts.at(-1) ?? '')?.[1] ?? '';
  return { town: town.slice(0, 80), country: /^[A-Z]{2}$/.test(p.country) ? p.country : last };
}

function place(p, which) {
  const ok = p && typeof p.name === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon)
    && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  if (!ok) throw new InputError(`Bitte wähle ${which} aus der Liste aus.`);
  if (!isZone(p.tz)) throw new InputError(`Für ${which} ist keine Zeitzone bekannt. Wähle einen anderen Ort in der Nähe.`);
  return { name: p.name.slice(0, 120), lat: p.lat, lon: p.lon, tz: p.tz, ...region(p) };
}

export function readTrip(body, now = Date.now()) {
  const from = place(body?.from, 'die Startadresse'), to = place(body?.to, 'die Zieladresse');
  const { start, end } = body, pattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  if (!pattern.test(start) || !pattern.test(end)) throw new InputError('Bitte gib Beginn und Ende des Termins an.');
  const s = utc(start.slice(0, 10), start.slice(11), to.tz), e = utc(end.slice(0, 10), end.slice(11), to.tz);
  if (!Number.isFinite(s) || !Number.isFinite(e)) throw new InputError('Bitte gib Beginn und Ende des Termins an.');
  if (e <= s) throw new InputError('Das Ende muss nach dem Beginn liegen.');
  if (s < now) throw new InputError('Der Beginn liegt in der Vergangenheit.');
  if (e > now + 365 * DAY) throw new InputError('Der Termin darf höchstens ein Jahr voraus liegen.');
  if (Math.abs(from.lat - to.lat) < 0.002 && Math.abs(from.lon - to.lon) < 0.002) throw new InputError('Start und Ziel sind derselbe Ort.');
  return { from, to, start, end };
}
