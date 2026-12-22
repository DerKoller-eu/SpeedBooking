// What a trip costs. Knows neither network nor user interface.
// Every item has a part for the whole group and a part per traveller, so the page can
// recalculate for more travellers without a new search: fixed + person * travellers.
const HOUR = 3600000;

export const COSTS = {
  hourly: 45,          // value of one hour of travelling, per person
  kmRate: 0.5,         // mileage allowance, also covers tolls and parking (Austria 2026)
  kmPassenger: 0.15,   // extra per passenger and km
  railKm: 0.2,         // rough standard fare per km, there is no open source for real fares
  transitMin: 3,       // cheapest ticket to or from an airport
  allowance: 30,       // daily allowance at home, 0 = leave out all allowances
  hotelMax: 150,       // per night and room, 0 = no limit
  hotelStars: 3,       // 0 = no matter
  hotelGuess: 120,     // per night, only without a price and without a limit
  taxiBase: 5, taxiKm: 2.7,
  rentalDay: 60, rentalKm: 0.12
};

// Austrian daily allowances abroad in euros, as of 1 January 2026, places near the border left out.
// https://www.wko.at/entlohnung/auslandsreise-kostensaetze
const ABROAD = {
  AL: 27.9, BY: 36.8, BE: 35.3, BA: 31, BG: 31, DK: 41.4, DE: 35.3, EE: 36.8, FI: 41.4, FR: 32.7, GR: 28.6, GB: 36.8,
  IE: 36.8, IS: 37.9, IT: 35.8, HR: 31, LV: 36.8, LI: 30.7, LT: 36.8, LU: 35.3, MT: 30.1, MD: 36.8, NL: 35.3, NO: 42.9,
  AT: 30, PL: 32.7, PT: 27.9, RO: 36.8, RU: 36.8, SE: 42.9, CH: 36.8, SK: 27.9, SI: 31, ES: 34.2, CZ: 31, TR: 31, UA: 36.8,
  HU: 26.6, CY: 28.6
};
const TOWNS = {
  BE: [41.4, /^(brüssel|bruxelles|brussel)/i], GB: [41.4, /^london/i], FR: [35.8, /^(paris|stra(ß|s)s?bou?rg)/i],
  IT: [40.6, /^(rom|roma|mailand|milano)$/i], HU: [31, /^budapest/i], SK: [31, /^(bratislava|pressburg)/i]
};

export function dailyRate(from, to, home) {
  if (!home) return 0;
  if (!to.country || !from.country || to.country === from.country) return home;
  const [rate, towns] = TOWNS[to.country] ?? [];
  return towns?.test(to.town ?? '') ? rate : ABROAD[to.country] ?? home;
}

// Daily allowances: nothing up to 3 hours, then a twelfth per started hour, the full rate from 11 hours on
export function allowanceDays(ms) {
  const hours = ms / HOUR, days = Math.floor(hours / 24), rest = hours - days * 24;
  return days + (rest <= 3 ? 0 : Math.min(12, Math.ceil(rest - 1e-9)) / 12);
}

const round = v => Math.round(v * 100) / 100;
const euro = v => v.toLocaleString('de-AT', { style: 'currency', currency: 'EUR' });
const total = list => list.reduce((a, b) => a + b, 0);

// hotel: { price } per night and room, or { price: null } if there is none within the limits
export function costsOf(o, { from, to, hotel, far }, config = {}) {
  const C = { ...COSTS, ...config };
  const steps = [...o.out.steps, ...o.back.steps], items = [];
  const add = (label, { fixed = 0, person = 0, note = '', estimated = true, open = false }) =>
    items.push({ label, fixed: round(fixed), person: round(person), note, estimated, open });
  const kms = kind => steps.filter(s => s.kind === kind).map(s => s.km ?? 0);

  const planes = steps.filter(s => s.kind === 'plane');
  if (planes.length) {
    const known = planes.every(s => s.price > 0);
    add('Flüge', { person: known ? total(planes.map(s => s.price)) : 0, open: !known, estimated: false,
      note: known ? 'Hin- und Rückflug einzeln gebucht, Aufgabegepäck meist extra' : 'Google Flights nennt keinen Preis' });
  }
  for (const r of o.rides) {
    add(r.label, { person: Math.max(C.transitMin, r.km * C.railKm) * r.times,
      note: `grob geschätzt mit ${euro(C.railKm)} je km, kein echter Ticketpreis` });
  }
  const own = total(kms('car'));
  if (own) {
    add(`Kilometergeld, ${own} km`, { fixed: own * (C.kmRate - C.kmPassenger), person: own * C.kmPassenger, estimated: false,
      note: `${euro(C.kmRate)} je km, deckt Maut und Parken ab` });
  }
  const taxis = kms('taxi');
  if (taxis.length) add(`Taxi, ${total(taxis)} km`, { fixed: total(taxis.map(km => C.taxiBase + km * C.taxiKm)) });
  const rental = kms('rental');
  if (rental.length) {
    const days = o.nights + 1;
    add(`Mietwagen, ${days} ${days === 1 ? 'Tag' : 'Tage'}`, { fixed: days * C.rentalDay + total(rental) * C.rentalKm, note: 'mit Sprit' });
  }
  if (o.nights) {
    const open = hotel?.price == null;
    add(`Hotel, ${o.nights} ${o.nights === 1 ? 'Nacht' : 'Nächte'}`, { person: open ? 0 : o.nights * hotel.price, open,
      estimated: !hotel || hotel.state !== 'found' || hotel.checkin !== o.stay.checkin || hotel.checkout !== o.stay.checkout,
      note: open ? 'kein Hotel innerhalb deiner Grenzen' : `${euro(hotel.price)} je Nacht, ein Zimmer je Person` });
  }
  const rate = far ? dailyRate(from, to, C.allowance) : 0, days = allowanceDays(o.back.arr - o.out.dep);
  if (rate && days) {
    add('Diäten', { person: days * rate, note: `${euro(rate)} je 24 Stunden`, estimated: to.country !== from.country });
  }
  return { items, time: round(o.total / 60 * C.hourly), hourly: C.hourly, open: items.some(i => i.open) };
}

const NEAR = 5, AROUND = 15; // km

// The cheapest hotel close to the destination that keeps the limits. Never silently a dearer one.
export function chooseHotel(list, { hotelMax, hotelStars }, distance) {
  const fits = list.map(h => ({ ...h, km: Math.round(distance(h) * 10) / 10 }))
    .filter(h => h.km <= AROUND && (!hotelStars || h.stars >= hotelStars)).sort((a, b) => a.price - b.price);
  const affordable = fits.filter(h => !hotelMax || h.price <= hotelMax);
  const pick = affordable.find(h => h.km <= NEAR) ?? affordable[0];
  if (pick) return { state: 'found', ...pick };
  return { state: 'none', price: null, cheapest: fits[0]?.price ?? null };
}
