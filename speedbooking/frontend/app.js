const $ = id => document.getElementById(id);

// Builds elements with text only, never from HTML strings: names come from outside services
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter(c => c != null && c !== false));
  return node;
}

async function api(path, options) {
  let res;
  try { res = await fetch(`./api/${path}`, options); } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('Die App ist nicht erreichbar. Prüfe die Verbindung zu Home Assistant.');
  }
  const body = await res.json().catch(() => null);
  // Only outside Home Assistant: the login has expired, the page shows the password field again
  if (res.status === 401) location.reload();
  if (!res.ok) throw new Error(body?.error ?? `Die App meldet Fehler ${res.status}.`);
  return body;
}

// Storage can be blocked in the companion app; the app works without it
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`speedbooking.${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`speedbooking.${key}`, JSON.stringify(value)); } catch { /* not saved */ } }
};

// ---------- Places ----------
const chosen = { from: null, to: null };

function placeField(id) {
  const input = $(id), list = $(`${id}-list`);
  let items = [], active = -1, timer, request;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const highlight = i => {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i >= 0) { input.setAttribute('aria-activedescendant', `${id}-${i}`); list.children[i].scrollIntoView({ block: 'nearest' }); }
  };
  const show = (places, empty) => {
    items = places;
    list.replaceChildren(...places.map((p, i) => el('li', { role: 'option', id: `${id}-${i}`, 'aria-selected': 'false', onclick: () => choose(p) },
      p.name, p.detail && el('span', {}, p.detail))));
    if (!places.length && empty) list.append(el('li', { class: 'empty' }, empty));
    const open = list.children.length > 0;
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
    active = -1;
  };
  const choose = p => { chosen[id] = p; input.value = label(p); close(); };
  const recent = () => show(store.get('recent', []).slice(0, 5));

  const search = async () => {
    const text = input.value.trim();
    request?.abort();
    if (text.length < 3) return text ? close() : recent();
    request = new AbortController();
    try {
      const places = await api(`places?text=${encodeURIComponent(text)}`, { signal: request.signal });
      if (document.activeElement === input) show(places, 'Nichts gefunden. Versuche es mit Straße und Ort.');
    } catch (err) {
      if (err.name !== 'AbortError') show([], err.message);
    }
  };

  input.addEventListener('input', () => { chosen[id] = null; clearTimeout(timer); timer = setTimeout(search, 350); });
  input.addEventListener('focus', () => { input.select(); if (!input.value) recent(); });
  // Keep the focus while tapping a suggestion, otherwise the list closes first
  list.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') e.preventDefault(); });
  input.addEventListener('blur', () => setTimeout(close, 200));
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') return close();
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight((active + 1) % items.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); highlight((active - 1 + items.length) % items.length); }
    if (e.key === 'Enter') { e.preventDefault(); choose(items[Math.max(active, 0)]); }
  });
  return { choose, search };
}
const label = p => [p.name, p.detail].filter(Boolean).join(', ');
const fields = { from: placeField('from'), to: placeField('to') };

$('swap').addEventListener('click', () => {
  [chosen.from, chosen.to] = [chosen.to, chosen.from];
  [$('from').value, $('to').value] = [$('to').value, $('from').value];
});

function remember(...places) {
  const all = [...places, ...store.get('recent', [])];
  store.set('recent', all.filter((p, i) => all.findIndex(q => label(q) === label(p)) === i).slice(0, 8));
}

// ---------- Dates ----------
const wall = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function defaultDates() {
  const d = new Date();
  do d.setDate(d.getDate() + 1); while ([0, 6].includes(d.getDay()));
  d.setHours(10, 0, 0, 0);
  $('start').value = wall(d);
  d.setHours(16);
  $('end').value = wall(d);
}
// Moving the start keeps the length of the appointment
let lastStart;
$('start').addEventListener('change', () => {
  const s = Date.parse($('start').value), e = Date.parse($('end').value);
  if (s && e && lastStart) $('end').value = wall(new Date(e + s - lastStart));
  if (s) lastStart = s;
});

// ---------- Search ----------
const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
const problem = (text, field) => {
  $('problem').textContent = text ?? '';
  $('problem').hidden = !text;
  for (const id of ['from', 'to']) $(id).setAttribute('aria-invalid', String(id === field));
};

let searching = null;
// While searching, the last result stays visible but cannot be used
function busy(on) {
  $('go').disabled = on;
  $('progress').hidden = !on;
  $('progress').querySelector('p').textContent = on ? 'Straßen, Fahrpläne und Flüge werden verglichen. Das kann bis zu einer Minute dauern.' : '';
  $('result').inert = on;
  $('result').setAttribute('aria-busy', String(on));
}

$('trip').addEventListener('submit', async e => {
  e.preventDefault();
  problem();
  for (const [id, name] of [['from', 'die Startadresse'], ['to', 'die Zieladresse']]) {
    if (chosen[id]) continue;
    $(id).focus();
    if ($(id).value.trim()) fields[id].search();
    return problem($(id).value.trim() ? `Wähle ${name} aus den Vorschlägen aus.` : `Gib ${name} ein.`, id);
  }
  const trip = { from: chosen.from, to: chosen.to, start: $('start').value, end: $('end').value };
  const result = $('result');
  document.activeElement?.blur();
  searching = new AbortController();
  const { signal } = searching;
  // Random, so that only this page can cancel the search. randomUUID would need HTTPS.
  trip.search = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  signal.addEventListener('abort', () => {
    fetch('./api/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ search: trip.search }) }).catch(() => {});
  });
  busy(true);
  $('progress').scrollIntoView({ block: 'nearest', behavior });
  try {
    const answer = await api('plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(trip), signal });
    if (signal.aborted) throw new Error(); // cancelled while the answer was being read
    busy(false);
    remember(trip.from, trip.to);
    store.set('last', { from: trip.from, to: trip.to });
    render(answer);
    result.querySelector('h2').focus({ preventScroll: true }); // so that screen readers continue here
    result.scrollIntoView({ block: 'start', behavior });
  } catch (err) {
    busy(false);
    // The last result stays, but it must not look like the answer to this search
    problem([signal.aborted ? 'Suche abgebrochen.' : err.message, plan && 'Unten steht noch das Ergebnis der vorigen Suche.'].filter(Boolean).join(' '));
    if (signal.aborted) $('go').focus({ preventScroll: true }); // the cancel button is gone
    $('problem').scrollIntoView({ block: 'nearest', behavior });
  }
});
$('cancel').addEventListener('click', () => searching?.abort());

// ---------- Results ----------
const duration = min => {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} Std.${m ? ` ${m} Min.` : ''}` : `${m} Min.`;
};
// Short form for narrow columns: 45 Min., 1:30 Std.
const brief = min => (min < 60 ? `${min} Min.` : `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} Std.`);
const clock = (ms, tz) => new Date(ms).toLocaleTimeString('de-AT', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
const day = (ms, tz) => new Date(ms).toLocaleDateString('de-AT', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).replace(/^(\S+?)\.?, /, '$1 ');
// Drawn for this app, 24 x 24. Buses share the sign of trains and rental cars that of cars, as in the legend.
const ICONS = {
  car: 'M2 17v-5l3.2-1.2L8 5.5h8l3.4 5.2L22 12v5h-2.2a2.6 2.6 0 0 1-5 0H9.2a2.6 2.6 0 0 1-5 0zM9.3 7.5 7.8 11h3.5V7.5zM13 7.5V11h4.3L15 7.5z',
  train: 'M7 2h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3zM6.5 5.5V11h11V5.5zM7 13.2v2.3h2.6v-2.3zM14.4 13.2v2.3H17v-2.3zM7 19.3h3L8 22.5H5zM14 19.3h3l2 3.2h-3z',
  plane: 'M22 12c0 1-1 1.7-2.5 1.7H15L9.8 22H7.6l2.6-8.3H5.8L4 16.2H2.2L3.4 12 2.2 7.8H4l1.8 2.5h4.4L7.6 2h2.2L15 10.3h4.5C21 10.3 22 11 22 12z',
  taxi: 'M9 2h6v3H9zM2 19v-5l3.2-1.2L8 7h8l3.4 5.7L22 14v5h-2.2a2.6 2.6 0 0 1-5 0H9.2a2.6 2.6 0 0 1-5 0zM9.3 9 7.8 13h3.5V9zM13 9v4h4.3L15 9z',
  walk: 'M13 1.5a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM10.5 7h3.2l1.8 3.2 3.5 1.3-.8 2-4.3-1.5-.6-.9-.6 3.2 3 3.2 1 5H14.5l-.9-4-3.4-3.3L9.3 19 5.8 22.5 4.2 21l3-3.2L9 9.8l-2 1.2v3H5V9.8z',
  wait: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM10.8 6v6.7l4.7 3 1.3-2-3.6-2.3V6z'
};
const looks = kind => ({ bus: 'train', rental: 'car' })[kind] ?? kind;
function icon(kind) {
  const [svg, shape] = ['svg', 'path'].map(tag => document.createElementNS('http://www.w3.org/2000/svg', tag));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  shape.setAttribute('d', ICONS[looks(kind)]);
  shape.setAttribute('fill-rule', 'evenodd');
  svg.append(shape);
  return svg;
}
const LEGEND = [['car', 'Auto'], ['train', 'Bahn, Bus'], ['plane', 'Flug'], ['taxi', 'Taxi'], ['walk', 'Zu Fuß'], ['wait', 'Warten, Umsteigen']];

const euro = v => new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(v);
const cents = v => new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' }).format(v);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const MAX_PEOPLE = 4; // one car, one taxi

// What a trip costs for n travellers. Every item has a part for the group and one per person.
const amount = (i, n) => i.fixed + i.person * n;
const cost = (o, n) => o.costs.items.reduce((sum, i) => sum + amount(i, n), 0);

let plan = null, costs = null; // costs: null until somebody asks for them
const view = { by: 'time', people: 1 };

function render(next) {
  if (next) { plan = next; costs = null; view.by = 'time'; }
  const { hints, zones } = plan, n = view.people, byCost = view.by === 'cost' && !!costs;
  const notes = [...plan.notes, ...(byCost ? costs.notes : [])], hotel = byCost && costs.hotel;
  // Routes with an unknown price cannot win on costs
  const options = byCost ? [...costs.options].sort((a, b) => a.costs.open - b.costs.open || cost(a, n) - cost(b, n)) : plan.options;
  const scale = Math.max(1, ...options.flatMap(o => [o.out.min + o.out.wait, o.back.min + o.back.wait]));
  const best = options[0], out = [];
  if (best) {
    const headline = !byCost ? `Am schnellsten: ${best.title}` : best.costs.open ? 'Bei allen Routen fehlt ein Preis' : `Am günstigsten: ${best.title}`;
    out.push(el('div', { class: 'answer' },
      el('h2', { tabindex: -1 }, headline),
      el('p', {}, byCost ? `Ausgaben hin und zurück${n > 1 ? ` für ${n} Reisende` : ''}.`
        : 'Zeit von Tür zu Tür, hin und zurück. Uhrzeiten gelten am jeweiligen Ort.')), controls(byCost));
    const used = new Set(options.flatMap(o => [...o.out.steps, ...o.back.steps, (o.out.wait || o.back.wait) && { kind: 'wait' }].filter(Boolean).map(s => looks(s.kind))));
    out.push(el('div', { class: 'legend' }, LEGEND.filter(([k]) => used.has(k)).map(([k, t]) => el('span', {}, el('i', { class: k }, icon(k)), t))));
    out.push(...options.map((o, i) => option(o, i === 0, scale, zones, byCost)));
    if (hotel) out.push(el('section', { class: 'block', id: 'hotel' }, el('h3', {}, 'Hotel'), hotelText(hotel, zones.to).map(t => el('p', {}, t))));
  } else {
    out.push(el('div', { class: 'answer' }, el('h2', { tabindex: -1 }, 'Keine Route gefunden')));
  }
  if (hints.length) {
    out.push(el('section', { class: 'block' }, el('h3', {}, 'Ein Flug könnte sich lohnen'),
      el('p', {}, 'Nur aus Entfernungen geschätzt, je Richtung. Ob es diese Flüge gibt, ist nicht geprüft. Für echte Flugzeiten trage in der App-Konfiguration einen SerpApi-Schlüssel ein.'),
      el('ul', {}, hints.map(h => el('li', {}, el('span', {}, `${h.fromName} – ${h.toName}`), el('span', {}, `ca. ${duration(h.min)}`))))));
  }
  if (notes.length) out.push(el('section', { class: 'block' }, el('h3', {}, 'Hinweise'), notes.map(t => el('p', {}, t)), el('p', {}, 'Fehlt etwas? „Dienste prüfen“ weiter unten zeigt, welcher Dienst antwortet.')));
  $('result').replaceChildren(...out);
}

// Costs are fetched once per search and only here. Everything else just rearranges the result.
async function showCosts() {
  const current = plan, message = $('costs-message');
  if (!costs || costs.hotel?.reason === 'failed') {
    if ($('by-cost').getAttribute('aria-disabled') === 'true') return;
    $('by-cost').setAttribute('aria-disabled', 'true');
    message.textContent = 'Kosten werden berechnet …';
    try {
      const answer = await api('costs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: current.id }) });
      if (plan !== current || !$('by-cost')) return; // another search came in between
      costs = answer;
    } catch (err) {
      message.textContent = err.message;
      $('by-cost')?.setAttribute('aria-disabled', 'false');
      return;
    }
  }
  view.by = 'cost';
  render();
  $('by-cost').focus({ preventScroll: true });
}
function controls(byCost) {
  const people = el('select', { id: 'people', onchange: e => { view.people = Number(e.target.value); render(); $('people').focus({ preventScroll: true }); } },
    Array.from({ length: MAX_PEOPLE }, (_, i) => el('option', { value: i + 1, selected: view.people === i + 1 }, String(i + 1))));
  return el('div', { class: 'controls' },
    el('div', { class: 'switch', role: 'group', 'aria-label': 'Sortieren nach' },
      el('button', { type: 'button', id: 'by-time', 'aria-pressed': String(!byCost), onclick: () => { view.by = 'time'; render(); $('by-time').focus({ preventScroll: true }); } }, 'Zeit'),
      el('button', { type: 'button', id: 'by-cost', 'aria-pressed': String(byCost), onclick: showCosts }, 'Kosten')),
    byCost ? el('div', { class: 'travellers' }, el('label', { for: 'people' }, 'Reisende'), people) : el('p', { id: 'costs-message', role: 'status' }));
}

function hotelText(h, tz) {
  const date = d => day(Date.parse(`${d}T12:00:00Z`), tz);
  const limits = [h.stars && `ab ${plural(h.stars, 'Stern', 'Sternen')}`, h.max && `bis ${euro(h.max)} je Nacht`].filter(Boolean).join(' und ');
  const nights = `${date(h.checkin)} bis ${date(h.checkout)}`;
  if (h.state === 'found') {
    return [`${h.name}: ${cents(h.price)} je Nacht${h.class ? `, ${plural(h.class, 'Stern', 'Sterne')}` : ''}, ${String(h.km).replace('.', ',')} km Luftlinie vom Ziel.`,
      `${nights}: günstigster Treffer bei Google Hotels${limits ? ` ${limits}` : ''}. Prüfe den Preis vor dem Buchen.`];
  }
  if (h.state === 'none') {
    return [`Für ${nights} wurde in der Nähe des Ziels kein Hotel ${limits || 'mit Preis'} gefunden.`,
      h.cheapest && `Das günstigste mit genug Sternen kostet ${cents(h.cheapest)} je Nacht. Es ist nicht eingerechnet, die Kosten sind ohne Hotel angegeben.`,
      !h.cheapest && 'Die Kosten sind ohne Hotel angegeben.', 'Die Grenzen änderst du in der App-Konfiguration.'].filter(Boolean);
  }
  const why = { key: 'Für echte Hotelpreise trage in der App-Konfiguration einen SerpApi-Schlüssel ein.', town: 'Zum Ziel ist kein Ortsname bekannt. Wähle es noch einmal aus den Vorschlägen aus.',
    failed: 'Die Hotelsuche hat gerade nicht geklappt.' }[h.reason];
  return [`Gerechnet mit ${euro(h.price)} je Nacht${h.max ? ', deinem Höchstpreis' : ', einer Annahme'}. Ob es dafür ein Hotel gibt, ist nicht geprüft.`, why];
}

function option(o, first, scale, zones, byCost) {
  const n = view.people, items = byCost ? o.costs.items : [];
  const nights = [o.out.night && 'Anreise am Vortag', o.back.night && 'Rückreise am nächsten Tag'].filter(Boolean);
  return el('article', { class: first ? 'option first' : 'option' },
    el('div', { class: 'head' }, el('h3', {}, o.title), el('strong', {}, byCost ? `${o.costs.open ? 'ab ' : 'ca. '}${euro(cost(o, n))}` : duration(o.total))),
    byCost && el('p', { class: 'second' }, el('span', {}, 'Von Tür zu Tür'), el('span', {}, duration(o.total))),
    way('Hin', o.out, 'out', scale, zones.from, zones.to),
    way('Zurück', o.back, 'back', scale, zones.to, zones.from),
    o.nights > 0 && el('p', { class: 'remark' }, [plural(o.nights, 'Übernachtung', 'Übernachtungen'), nights.join(', ')].filter(Boolean).join(': ')),
    items.filter(i => i.open).map(i => el('p', { class: 'remark' }, `Kosten ohne ${i.label.split(',')[0]}: ${i.note}`)),
    o.out.wait > 0 && el('p', { class: 'remark' }, `${duration(o.out.wait)} früher am Ziel als nötig, mitgezählt`),
    o.back.wait > 0 && el('p', { class: 'remark' }, `${duration(o.back.wait)} Wartezeit vor der Rückreise, mitgezählt`),
    byCost && el('details', { class: 'costs' }, el('summary', {}, 'Kosten anzeigen'),
      el('ul', {}, items.map(i => el('li', {}, el('div', {}, i.label, i.note && el('span', {}, i.note)),
        el('b', {}, i.open ? 'offen' : `${i.estimated ? 'ca. ' : ''}${cents(amount(i, n))}`))),
      el('li', { class: 'sum' }, el('div', {}, 'Gesamt'), el('b', {}, cents(cost(o, n)))))),
    el('details', {}, el('summary', {}, 'Ablauf anzeigen'),
      el('h4', {}, `Hin, ${day(o.out.dep, zones.from)}`), steps(o.out.steps, zones, 'out'),
      el('h4', {}, `Zurück, ${day(o.back.dep, zones.to)}`),
      steps(o.back.steps, zones, 'back'),
      o.alternatives.map(a => el('p', { class: 'also' }, `Alternative ${a}`))));
}

function way(name, w, dir, scale, tzStart, tzEnd) {
  const parts = w.steps.map(s => [s.kind, s.min]);
  if (w.wait) (dir === 'out' ? parts.push(['wait', w.wait]) : parts.unshift(['wait', w.wait]));
  const total = w.min + w.wait;
  const band = el('div', { class: 'band', 'aria-hidden': 'true' }, parts.filter(p => p[1] > 0).map(([kind, min]) => {
    const i = el('i', { class: kind }, icon(kind)); // CSS hides the icon where it does not fit
    i.style.flexGrow = min;
    return i;
  }));
  band.style.width = `${total / scale * 100}%`;
  return el('div', { class: 'way' },
    el('p', {}, el('span', {}, `${name} ${day(w.dep, tzStart)}, ${clock(w.dep, tzStart)} – ${clock(w.arr, tzEnd)}`), el('span', {}, brief(w.min))), band);
}

// Local time switches with the first flight, otherwise at the arrival
function steps(list, zones, dir) {
  const [a, b] = dir === 'out' ? [zones.from, zones.to] : [zones.to, zones.from];
  const flight = list.findIndex(s => s.kind === 'plane');
  return el('ol', { class: 'steps' }, list.map((s, i) => el('li', {},
    el('time', {}, clock(s.start, flight >= 0 && i > flight ? b : a)), el('i', { class: s.kind }),
    el('div', {}, s.text, s.note && el('span', {}, s.note)),
    el('b', {}, `${s.estimated ? 'ca. ' : ''}${brief(s.min)}`))));
}

// ---------- Diagnosis ----------
$('run-check').addEventListener('click', async () => {
  const out = $('check-result');
  $('run-check').disabled = true;
  out.replaceChildren(el('p', {}, 'Alle Dienste werden kurz abgefragt …'));
  try {
    const { version, services } = await api('check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const word = s => (s.ok === null ? 'aus' : s.ok ? 'in Ordnung' : 'Fehler');
    out.replaceChildren(
      el('ul', {}, services.map(s => el('li', { class: s.ok === false ? 'bad' : '' }, el('strong', {}, `${s.name}: ${word(s)}`),
        el('span', {}, s.message + (s.ms ? ` (${(s.ms / 1000).toFixed(1).replace('.', ',')} s)` : ''))))),
      el('p', {}, `Version ${version}, ${new Date().toLocaleString('de-AT')}. Enthält weder Schlüssel noch deine Adressen.`));
  } catch (err) {
    out.replaceChildren(el('p', {}, err.message));
  } finally {
    $('run-check').disabled = false;
  }
});

// ---------- Start ----------
defaultDates();
lastStart = Date.parse($('start').value);
const last = store.get('last');
if (last?.from && last?.to) { fields.from.choose(last.from); fields.to.choose(last.to); }
api('info').then(i => {
  $('version').textContent = `Version ${i.version}`;
  $('logout-line').hidden = !i.viaPassword;
  $('external').hidden = i.external !== 'short';
  $('external').textContent = 'Der Zugriff von außen ist aus: Das Passwort in der App-Konfiguration braucht mindestens 12 Zeichen.';
}).catch(() => {});
$('logout').addEventListener('click', async () => {
  await fetch('./logout', { method: 'POST' }).catch(() => {});
  try { for (const k of ['recent', 'last', 'by']) localStorage.removeItem(`speedbooking.${k}`); } catch { /* storage blocked */ }
  location.reload();
});
