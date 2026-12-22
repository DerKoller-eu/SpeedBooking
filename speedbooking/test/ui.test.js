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
  await page.locator('.option.first summary').tap();
  assert.ok(await page.locator('.option.first .steps li').count() > 4);
  assert.ok(await noOverflow(page));
  await shot('4-ablauf');
  assert.deepEqual(errors, []);
  await page.reload();
  assert.equal(await page.inputValue('#to'), 'Rathausmarkt 1, Hamburg, DE', 'remembers the last search');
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
