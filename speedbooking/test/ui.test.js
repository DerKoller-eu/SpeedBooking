// The page on a phone-sized screen, operated like a person would. Needs Playwright with Chromium.
// SCREENSHOTS=<folder> also saves pictures.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { startServer, startServices, trip } from './helpers.js';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const PASSWORD = 'nur-fuer-den-test-1';
let services, app, second, browser;
before(async () => {
  services = await startServices();
  app = await startServer({ env: services.env, options: { serpapi_key: 'x', external_password: PASSWORD } });
  second = await startServer({ env: services.env, options: { serpapi_key: 'x' } }); // each allows only six searches a minute
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await app?.stop(); await second?.stop(); await services?.stop(); });

async function open(options = {}, url = app.base) {
  const context = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined, locale: 'de-AT', timezoneId: 'Europe/Vienna', ...options });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  return { page, errors, shot: name => process.env.SCREENSHOTS && page.screenshot({ path: path.join(process.env.SCREENSHOTS, `${name}.png`), fullPage: true }) };
}
const pick = async (page, id, text) => {
  await page.locator(`#${id}`).pressSequentially(text);
  await page.locator(`#${id}-list li[role=option]`).first().tap();
};
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('search from two addresses to the result', async () => {
  const { page, errors, shot } = await open();
  await shot('1-start');
  await page.locator('#from').pressSequentially('haupt');
  await page.locator('#from-list li').first().waitFor();
  await shot('2-vorschlaege');
  await page.locator('#from-list li').first().tap();
  assert.equal(await page.inputValue('#from'), 'Hauptplatz 1, Graz, AT');
  await pick(page, 'to', 'rathaus');
  await page.fill('#start', trip().start);
  await page.fill('#end', trip().end);
  await page.tap('#go');
  await page.locator('.option').first().waitFor();
  assert.match(await page.locator('.answer h2').textContent(), /^Am schnellsten: /);
  assert.ok(await page.locator('.option').count() >= 3);
  await shot('3-ergebnis');
  await page.locator('.option.first summary').last().tap();
  assert.ok(await page.locator('.option.first .steps li').count() > 4);
  assert.ok(await noOverflow(page));
  await shot('4-ablauf');
  assert.deepEqual(errors, []);
  await page.reload();
  assert.equal(await page.inputValue('#to'), 'Rathausmarkt 1, Hamburg, DE', 'remembers the last search');
});

test('costs: sorting, travellers, details, hotel', async () => {
  const { page, errors, shot } = await open();
  await pick(page, 'from', 'haupt');
  await pick(page, 'to', 'rathaus');
  await page.fill('#start', trip().start.replace('T13:00', 'T08:00'));
  await page.fill('#end', trip().end);
  const asked = { plan: 0, costs: 0 }, hotels = () => services.requests.filter(r => r.query.engine === 'google_hotels').length, before = hotels();
  page.on('request', r => { const name = r.url().split('/api/')[1]; if (name in asked) asked[name]++; });
  await page.tap('#go');
  await page.locator('.option').first().waitFor();
  assert.equal(await page.getAttribute('#by-time', 'aria-pressed'), 'true');
  assert.equal(hotels(), before, 'no hotel search for the time');
  assert.doesNotMatch(await page.locator('#result').textContent(), /€/);
  await page.tap('#by-cost');
  await page.locator('#people').waitFor();
  assert.match(await page.locator('.answer h2').textContent(), /^Am günstigsten: /);
  const prices = async () => (await page.locator('.option .head strong').allTextContents()).map(t => Number(t.replace(/\D/g, '')));
  const one = await prices();
  assert.deepEqual(one, [...one].sort((a, b) => a - b));
  assert.match(await page.locator('#hotel').textContent(), /Hotel 2: €\s118,00 je Nacht, 3 Sterne/);
  await page.selectOption('#people', '3');
  assert.ok((await prices())[0] > one[0]);
  await page.locator('.option.first .costs summary').tap();
  assert.match(await page.locator('.option.first .costs').textContent(), /Hotel, 1 Nacht.*Gesamt/);
  assert.doesNotMatch(await page.locator('#result').textContent(), /je Stunde|Diäten/);
  assert.ok(await noOverflow(page));
  await shot('8-kosten');
  await page.tap('#by-time');
  assert.match(await page.locator('.answer h2').textContent(), /^Am schnellsten: /);
  await shot('10-zeit');
  await page.tap('#by-cost');
  await page.locator('#hotel').waitFor();
  assert.deepEqual(asked, { plan: 1, costs: 1 }, 'nothing is asked twice');
  assert.equal(hotels(), before + 1);
  services.state.hotels = [];
  await page.fill('#start', trip().start.replace('T13:00', 'T08:15'));
  await page.fill('#end', trip({}).end.replace(/^.{10}/, d => new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)));
  await page.tap('#go');
  await page.waitForFunction(() => document.querySelector('#by-time')?.getAttribute('aria-pressed') === 'true');
  await page.tap('#by-cost');
  await page.locator('#hotel', { hasText: 'kein Hotel' }).waitFor();
  assert.match(await page.locator('.answer h2').textContent(), /fehlt ein Preis/);
  assert.match(await page.locator('.option').first().textContent(), /Kosten ohne Hotel: kein Hotel innerhalb/);
  await shot('9-kein-hotel');
  services.state.hotels = null;
  assert.deepEqual(errors, []);
});

test('from outside: password, search, log out', async () => {
  const { page, errors, shot } = await open({}, app.external);
  await shot('7-anmelden');
  await page.fill('#password', 'falsch');
  await page.tap('#go');
  assert.match(await page.locator('.problem').textContent(), /stimmt nicht/);
  await page.fill('#password', PASSWORD);
  await page.tap('#go');
  await page.locator('#logout').waitFor();
  await pick(page, 'from', 'haupt');
  await pick(page, 'to', 'rathaus');
  await page.fill('#start', trip().start);
  await page.fill('#end', trip().end);
  await page.tap('#go');
  await page.locator('.option').first().waitFor();
  await page.tap('#logout');
  await page.locator('#password').waitFor();
  assert.equal(await page.evaluate(() => localStorage.length), 0, 'leaves no addresses behind');
  // The browser itself reports the 401 of the login page
  assert.deepEqual(errors.filter(e => !/401/.test(e)), []);
});

test('no logout inside Home Assistant', async () => {
  const { page } = await open();
  await page.waitForFunction(() => document.getElementById('version').textContent);
  assert.equal(await page.locator('#logout').isVisible(), false);
});

test('waiting time is explained, the travel time fits the clock times', async () => {
  const { page } = await open();
  await pick(page, 'from', 'haupt');
  await pick(page, 'to', 'rathaus');
  await page.fill('#start', trip().start);
  await page.fill('#end', trip().end);
  const answer = page.waitForResponse(r => r.url().endsWith('/api/plan'));
  await page.tap('#go');
  const { options } = await (await answer).json();
  await page.locator('.option').first().waitFor();
  for (const [i, o] of options.entries()) {
    const text = await page.locator('.option').nth(i).textContent();
    for (const w of [o.out, o.back]) {
      assert.equal(Math.round((w.arr - w.dep) / 60000), w.min);
      assert.ok(text.includes(`${Math.floor(w.min / 60)}:${String(w.min % 60).padStart(2, '0')} Std.`), o.title);
    }
    assert.equal((text.match(/mitgezählt/g) ?? []).length, [o.out.wait, o.back.wait].filter(Boolean).length, o.title);
  }
});

test('typed but not chosen: asks to choose', async () => {
  const { page } = await open();
  await page.fill('#from', 'haupt');
  await page.tap('#go');
  assert.match(await page.locator('#problem').textContent(), /Startadresse aus den Vorschlägen/);
});

test('names from outside services cannot inject code', async () => {
  const evil = '<img src=x onerror="window.hacked=1">';
  services.state.places = [{ type: 'PLACE', name: evil, id: '1', lat: 47, lon: 15, tz: 'Europe/Vienna', tokens: [], areas: [], score: 1 }];
  const { page } = await open();
  await page.locator('#from').pressSequentially('boese');
  await page.locator('#from-list li').first().waitFor();
  assert.equal(await page.locator('#from-list li').first().textContent(), evil);
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  services.state.places = null;
});

test('diagnosis on the page', async () => {
  const { page, errors, shot } = await open();
  await page.tap('#run-check');
  await page.locator('#check-result li').nth(4).waitFor();
  assert.match(await page.locator('#check-result').textContent(), /Bahn und Öffis: in Ordnung/);
  await shot('6-diagnose');
  assert.deepEqual(errors, []);
});

test('dark mode and small screens', async () => {
  const { page, errors, shot } = await open({ colorScheme: 'dark', viewport: { width: 320, height: 640 } });
  await pick(page, 'from', 'haupt');
  await pick(page, 'to', 'rathaus');
  await page.fill('#start', trip().start);
  await page.fill('#end', trip().end);
  await page.tap('#go');
  await page.locator('.option').first().waitFor();
  assert.ok(await noOverflow(page));
  await shot('5-dunkel');
  assert.deepEqual(errors, []);
});

const search = async page => {
  await pick(page, 'from', 'haupt');
  await pick(page, 'to', 'rathaus');
  await page.fill('#start', trip().start);
  await page.fill('#end', trip().end);
  await page.tap('#go');
};

test('large text: switch, travellers and dates are not cut off', async () => {
  const { page, shot } = await open({}, second.base);
  await search(page);
  await page.tap('#by-cost');
  await page.locator('#people').waitFor();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const size of [17, 23, 28, 34, 40]) {
      await page.evaluate(px => { document.documentElement.style.fontSize = `${px}px`; }, size);
      const cut = await page.evaluate(() => [...document.querySelectorAll('.switch, .travellers, .times input')]
        .filter(e => e.scrollWidth > e.clientWidth).map(e => e.id || e.className));
      assert.deepEqual(cut, [], `${width} px wide, ${size} px text`);
      // innerWidth grows with content that is too wide, the chosen width does not
      const wide = await page.evaluate(w => [...document.querySelectorAll('body *')].filter(e => e.checkVisibility() && e.getBoundingClientRect().right > w + .5).map(e => `${e.tagName}.${e.className} ${e.textContent.slice(0, 30)}`), width);
      assert.deepEqual(wide, [], `${width} px wide, ${size} px text`);
    }
    await shot(`11-grosse-schrift-${width}`);
  }
});

test('bars are readable without colours', async () => {
  const { page } = await open({}, second.base);
  await search(page);
  await page.locator('.option').first().waitFor();
  const { missing, shown } = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('.band i')].map(i => ({ wide: i.clientWidth >= 22, icon: i.querySelector('svg').getBoundingClientRect().width > 0 }));
    return { missing: bars.filter(b => b.wide !== b.icon).length, shown: bars.filter(b => b.icon).length };
  });
  assert.equal(missing, 0);
  assert.ok(shown >= 6);
  assert.equal(await page.locator('.legend svg').count(), await page.locator('.legend span').count());
  assert.ok(await page.evaluate(() => document.querySelector('.legend').getBoundingClientRect().bottom <= document.querySelector('.option').getBoundingClientRect().top), 'legend comes first');
});

test('no part of a route looks like the blue of the app, light and dark', async () => {
  for (const colorScheme of ['light', 'dark']) {
    const { page } = await open({ colorScheme }, second.base);
    const { header, parts } = await page.evaluate(() => {
      const colour = e => getComputedStyle(e).backgroundColor;
      const parts = ['car', 'train', 'plane', 'taxi', 'walk', 'wait'].map(k => {
        const i = document.createElement('i');
        i.className = k;
        document.body.append(i);
        return colour(i);
      });
      return { header: colour(document.querySelector('.sign')), parts };
    });
    assert.equal(new Set([header, ...parts]).size, 7, colorScheme);
    const blueish = parts.map(c => c.match(/\d+/g).map(Number)).filter(([r, g, b]) => b > Math.max(r, g) + 30);
    assert.deepEqual(blueish, [], colorScheme);
  }
});

test('a failed or cancelled search keeps the last result', async () => {
  const { page, shot } = await open({}, second.base);
  await search(page);
  await page.locator('.option').first().waitFor();
  const before = await page.locator('#result').textContent();
  await page.route('**/api/plan', r => r.abort());
  await page.tap('#go');
  await page.locator('#problem', { hasText: /nicht erreichbar.*vorigen Suche/ }).waitFor();
  assert.equal(await page.locator('#result').textContent(), before);
  await page.unroute('**/api/plan');
  await page.route('**/api/plan', () => {}); // never answers
  await page.tap('#go');
  await page.locator('#cancel').waitFor();
  assert.equal(await page.evaluate(() => document.getElementById('result').inert), true);
  await shot('12-suche-laeuft');
  await page.tap('#cancel');
  await page.locator('#problem', { hasText: /abgebrochen.*vorigen Suche/ }).waitFor();
  assert.equal(await page.locator('#progress').isVisible(), false);
  assert.equal(await page.locator('#result').textContent(), before);
  await page.unroute('**/api/plan');
  await page.tap('#by-cost'); // usable again
  await page.locator('#people').waitFor();
  await page.tap('#go');
  await page.waitForFunction(() => document.querySelector('#by-time')?.getAttribute('aria-pressed') === 'true');
  assert.equal(await page.locator('#problem').isVisible(), false);
});

test('cancelling the first search does not mention an earlier one', async () => {
  const { page } = await open({}, second.base);
  await page.route('**/api/plan', () => {});
  await search(page);
  await page.tap('#cancel');
  await page.locator('#problem:visible').waitFor();
  assert.equal(await page.locator('#problem').textContent(), 'Suche abgebrochen.');
});

test('cancelling also stops the server', async () => {
  const own = await startServer({ env: services.env, options: { serpapi_key: 'x' } }); // nothing cached yet
  const flights = () => services.requests.filter(r => r.path === '/search.json').length, before = flights();
  services.state.slowRoads = 500;
  try {
    const { page } = await open({}, own.base);
    const cancelled = page.waitForResponse(r => r.url().endsWith('/api/cancel'));
    await search(page);
    await page.tap('#cancel');
    assert.equal((await cancelled).status(), 204);
    await page.waitForTimeout(1000);
    assert.equal(flights(), before);
  } finally { services.state.slowRoads = 0; await own.stop(); }
});

test('works in browsers without AbortSignal.throwIfAborted', async () => {
  const { page, errors } = await open();
  await page.addInitScript(() => { delete AbortSignal.prototype.throwIfAborted; });
  await page.goto(second.base);
  await search(page);
  await page.locator('.option').first().waitFor();
  assert.equal(await page.evaluate(() => 'throwIfAborted' in AbortSignal.prototype), false);
  assert.equal(await page.locator('#problem').isVisible(), false);
  assert.deepEqual(errors.filter(e => !/404/.test(e)), []);
});
