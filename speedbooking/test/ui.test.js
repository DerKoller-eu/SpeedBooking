// The page on a phone-sized screen, operated like a person would. Needs Playwright with Chromium.
// SCREENSHOTS=<folder> also saves pictures.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { startServer, startServices, trip } from './helpers.js';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const PASSWORD = 'nur-fuer-den-test-1';
let services, app, browser;
before(async () => {
  services = await startServices();
  app = await startServer({ env: services.env, options: { serpapi_key: 'x', external_password: PASSWORD } });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await app?.stop(); await services?.stop(); });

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
