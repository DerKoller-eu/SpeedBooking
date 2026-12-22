// What a trip costs. Knows neither network nor user interface.
// Every item has a part for the whole group and a part per traveller, so the page can
// recalculate for more travellers without a new search: fixed + person * travellers.
export const COSTS = {
  kmRate: 0.5,         // mileage allowance, also covers tolls and parking (Austria 2026)
  kmPassenger: 0.15,   // extra per passenger and km
  railKm: 0.2,         // rough standard fare per km, there is no open source for real fares
  transitMin: 3,       // cheapest ticket to or from an airport
  hotelMax: 150,       // per night and room, 0 = no limit
  hotelStars: 3,       // 0 = no matter
  hotelGuess: 120,     // per night, only without a price and without a limit
  taxiBase: 5, taxiKm: 2.7,
  rentalDay: 60, rentalKm: 0.12
};

const round = v => Math.round(v * 100) / 100;
const euro = v => v.toLocaleString('de-AT', { style: 'currency', currency: 'EUR' });
const total = list => list.reduce((a, b) => a + b, 0);

// hotel: { price } per night and room, or { price: null } if there is none within the limits
export function costsOf(o, { hotel }, config = {}) {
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
  return { items, open: items.some(i => i.open) };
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
