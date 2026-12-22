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
  $('go').disabled = true;
  result.setAttribute('aria-busy', 'true');
  result.replaceChildren(el('p', { class: 'working', role: 'status' }, 'Straßen, Fahrpläne und Flughäfen werden verglichen. Das kann bis zu einer Minute dauern.'));
  result.scrollIntoView({ block: 'nearest', behavior });
  try {
    const plan = await api('plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(trip) });
    remember(trip.from, trip.to);
    store.set('last', { from: trip.from, to: trip.to });
    render(plan);
    result.querySelector('h2').focus({ preventScroll: true }); // so that screen readers continue here
    result.scrollIntoView({ block: 'start', behavior });
  } catch (err) {
    result.replaceChildren();
    problem(err.message);
  } finally {
    $('go').disabled = false;
    result.setAttribute('aria-busy', 'false');
  }
});

// ---------- Results ----------
const duration = min => {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} Std.${m ? ` ${m} Min.` : ''}` : `${m} Min.`;
};
// Short form for narrow columns: 45 Min., 1:30 Std.
const brief = min => (min < 60 ? `${min} Min.` : `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} Std.`);
const clock = (ms, tz) => new Date(ms).toLocaleTimeString('de-AT', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
const day = (ms, tz) => new Date(ms).toLocaleDateString('de-AT', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).replace(/^(\S+?)\.?, /, '$1 ');
const LEGEND = [['car', 'Auto'], ['train', 'Bahn, Bus'], ['plane', 'Flug'], ['taxi', 'Taxi'], ['walk', 'Zu Fuß'], ['wait', 'Warten, Umsteigen']];

function render({ options, hints, notes, zones }) {
  const scale = Math.max(1, ...options.flatMap(o => [o.out.min + o.out.wait, o.back.min + o.back.wait]));
  const best = options[0], out = [];
  if (best) {
    out.push(el('div', { class: 'answer' },
      el('h2', { tabindex: -1 }, `Am schnellsten: ${best.title}`),
      el('p', {}, `Zeit von Tür zu Tür, hin und zurück. Uhrzeiten gelten am jeweiligen Ort.`)));
    out.push(...options.map((o, i) => option(o, i === 0, scale, zones)));
    const used = new Set(options.flatMap(o => [...o.out.steps, ...o.back.steps].map(s => ({ bus: 'train', rental: 'car' })[s.kind] ?? s.kind)));
    out.push(el('div', { class: 'legend' }, LEGEND.filter(([k]) => used.has(k)).map(([k, t]) => el('span', {}, el('i', { class: k }), t))));
  } else {
    out.push(el('div', { class: 'answer' }, el('h2', { tabindex: -1 }, 'Keine Route gefunden')));
  }
  if (hints.length) {
    out.push(el('section', { class: 'block' }, el('h3', {}, 'Ein Flug könnte sich lohnen'),
      el('p', {}, 'Nur aus Entfernungen geschätzt, je Richtung. Ob es diese Flüge gibt, ist nicht geprüft. Für echte Flugzeiten trage in der App-Konfiguration einen SerpApi-Schlüssel ein.'),
      el('ul', {}, hints.map(h => el('li', {}, el('span', {}, `${h.fromName} – ${h.toName}`), el('span', {}, `ca. ${duration(h.min)}`))))));
  }
  if (notes.length) out.push(el('section', { class: 'block' }, el('h3', {}, 'Hinweise'), notes.map(n => el('p', {}, n)), el('p', {}, 'Fehlt etwas? „Dienste prüfen“ weiter unten zeigt, welcher Dienst antwortet.')));
  $('result').replaceChildren(...out);
}

function option(o, first, scale, zones) {
  const nights = [o.out.night && 'Anreise am Vortag', o.back.night && 'Rückreise am nächsten Tag'].filter(Boolean);
  return el('article', { class: first ? 'option first' : 'option' },
    el('div', { class: 'head' }, el('h3', {}, o.title), el('strong', {}, duration(o.total))),
    way('Hin', o.out, 'out', scale, zones.from, zones.to),
    way('Zurück', o.back, 'back', scale, zones.to, zones.from),
    nights.length > 0 && el('p', { class: 'remark' }, `Mit Übernachtung: ${nights.join(', ')}`),
    o.out.wait > 0 && el('p', { class: 'remark' }, `${duration(o.out.wait)} früher am Ziel als nötig, mitgezählt`),
    o.back.wait > 0 && el('p', { class: 'remark' }, `${duration(o.back.wait)} Wartezeit vor der Rückreise, mitgezählt`),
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
    const i = el('i', { class: kind });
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
  try { for (const k of ['recent', 'last']) localStorage.removeItem(`speedbooking.${k}`); } catch { /* storage blocked */ }
  location.reload();
});
