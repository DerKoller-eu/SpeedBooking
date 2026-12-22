// Local times with time zones, without extra packages.
// Everything is calculated in UTC milliseconds; a zone only matters for input and display.

export const MIN = 60000;
export const DAY = 24 * 60 * MIN;

const formats = new Map();
function format(tz) {
  if (!formats.has(tz)) {
    if (formats.size >= 100) formats.clear(); // zones can come from outside, in any spelling
    formats.set(tz, new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }));
  }
  return formats.get(tz);
}

export function isZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try { format(tz); return true; } catch { return false; }
}

// UTC ms -> { date: 'YYYY-MM-DD', time: 'HH:MM' } in the given zone
export function local(ms, tz) {
  const p = Object.fromEntries(format(tz).formatToParts(ms).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, second: p.second };
}

// 'YYYY-MM-DD', 'HH:MM' in the given zone -> UTC ms
export function utc(date, time, tz) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wall)) return NaN;
  const offset = ms => {
    const l = local(ms, tz);
    return Date.parse(`${l.date}T${l.time}:${l.second}Z`) - Math.floor(ms / 1000) * 1000;
  };
  // Second pass corrects the hours around a daylight saving change
  const first = wall - offset(wall);
  return wall - offset(first);
}

export function addDays(date, n) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

// Fallback for places and airports without a zone of their own
const COUNTRY = {
  AL: 'Tirane', AT: 'Vienna', BA: 'Sarajevo', BE: 'Brussels', BG: 'Sofia', BY: 'Minsk', CH: 'Zurich',
  CZ: 'Prague', DE: 'Berlin', DK: 'Copenhagen', EE: 'Tallinn', ES: 'Madrid', FI: 'Helsinki', FR: 'Paris',
  GB: 'London', GG: 'London', GI: 'Gibraltar', GR: 'Athens', HR: 'Zagreb', HU: 'Budapest', IE: 'Dublin',
  IM: 'London', IT: 'Rome', JE: 'London', LI: 'Vaduz', LT: 'Vilnius', LU: 'Luxembourg', LV: 'Riga',
  MD: 'Chisinau', ME: 'Podgorica', MK: 'Skopje', MT: 'Malta', NL: 'Amsterdam', NO: 'Oslo', PL: 'Warsaw',
  PT: 'Lisbon', RO: 'Bucharest', RS: 'Belgrade', RU: 'Moscow', SE: 'Stockholm', SI: 'Ljubljana',
  SK: 'Bratislava', TR: 'Istanbul', UA: 'Kyiv', XK: 'Belgrade'
};
export function zoneOf(country, lon) {
  if (country === 'IS') return 'Atlantic/Reykjavik';
  if (country === 'FO') return 'Atlantic/Faroe';
  if (country === 'PT' && lon < -20) return 'Atlantic/Azores';
  if (country === 'ES' && lon < -12) return 'Atlantic/Canary';
  return COUNTRY[country] ? `Europe/${COUNTRY[country]}` : null;
}
