// test/announcements.test.js — run with: npm test
// Special occasions: scheduling, time zones, display rules and access.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop } = require('./support/harness');
const { corporateSeed } = require('./support/corporate-seed');
Object.assign(process.env, { SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SERVICE_ROLE_KEY: 'k' });
const { zonedToUtc, wallClock, pickAnnouncements } = require('../server/announcements');

const API = '/api/announcements';
let app; let admin; let editor;
const local = (ms) => wallClock(Date.now() + ms, 'Africa/Lagos');
const H = 3600000;
const make = (more = {}) => ({ title: 'Test', message: 'Merry Christmas from the team', occasion: 'Merry Christmas', text_color: '#ffffff', background_color: '#000000', accent_color: '#0ea5e9', animation: 'scroll', position: 'top_bar', scope: 'site', starts_local: local(-H), ends_local: local(H), timezone: 'Africa/Lagos', priority: 5, dismissible: true, published: true, ...more });
const create = (more, who = admin) => who.req(API, { method: 'POST', body: make(more) });
const shown = async (page = 'home') => (await fetch(`${app.base}${API}?page=${page}`).then(r => r.json())).announcements;
const clear = async () => { for (const a of await app.rows('special_announcements')) await admin.req(`${API}/${a.id}`, { method: 'DELETE' }); };

before(async () => {
  app = await start({ port: 11131, dbPort: 11132, seed: { ...corporateSeed(), company_settings: [{ id: 1 }] } });
  admin = app.client(); await admin.login('testadmin');
  await admin.req('/api/admin/users', { method: 'POST', body: { username: 'some.editor', password: 'password-123', role: 'editor' } });
  editor = app.client(); await editor.login('some.editor', 'password-123');
});
after(stop);

test('times are read on the clocks of the chosen time zone', () => {
  assert.equal(zonedToUtc('2026-12-25T00:00', 'Africa/Lagos'), '2026-12-24T23:00:00.000Z');
  assert.equal(zonedToUtc('2026-07-04T00:00', 'America/New_York'), '2026-07-04T04:00:00.000Z');
  assert.equal(zonedToUtc('2026-12-25T00:00', 'America/New_York'), '2026-12-25T05:00:00.000Z');
  assert.equal(zonedToUtc('2026-02-30T00:00', 'UTC'), null);
  for (const z of ['Africa/Lagos', 'Asia/Kolkata', 'America/New_York']) assert.equal(wallClock(Date.parse(zonedToUtc('2026-10-31T21:15', z)), z), '2026-10-31T21:15');
});

test('a Christmas announcement starts and stops by itself', () => {
  const row = { id: 'a', published: true, scope: 'site', position: 'top_bar', priority: 5, starts_at: zonedToUtc('2026-12-24T00:00', 'Africa/Lagos'), ends_at: zonedToUtc('2026-12-26T23:59', 'Africa/Lagos') };
  const at = (t) => pickAnnouncements([row], { home: true, now: Date.parse(t) });
  assert.equal(at('2026-12-23T22:59:59Z').announcements.length, 0);
  assert.equal(at('2026-12-23T22:59:59Z').next_change_at, '2026-12-23T23:00:00.000Z', 'open pages know when to look again');
  assert.equal(at('2026-12-23T23:00:00Z').announcements.length, 1);
  assert.equal(at('2026-12-26T22:58:59Z').announcements.length, 1);
  assert.equal(at('2026-12-26T22:59:00Z').announcements.length, 0);
});

test('visitors see it only while it runs, with display fields only', async () => {
  assert.equal((await create({ published: false })).status, 201);
  assert.equal((await create({ title: 'Later', starts_local: local(H), ends_local: local(2 * H) })).status, 201);
  assert.deepEqual(await shown(), []);
  const { data } = await create({ title: 'Now' });
  const [a] = await shown('about');
  assert.equal(a.title, 'Now');
  for (const k of ['created_by', 'updated_by', 'priority', 'published', 'starts_at']) assert.ok(!(k in a), k);
  await app.patchDb('special_announcements', `id=eq.${data.announcement.id}`, { ends_at: new Date(Date.now() - 1000).toISOString() });
  await admin.req(`${API}/admin/settings`, { method: 'PUT', body: { enabled: true, max_visible: 2, default_timezone: 'Africa/Lagos' } }); // empties the short cache
  assert.deepEqual(await shown(), [], 'nobody had to remove it');
  const states = Object.fromEntries((await admin.req(`${API}/admin/all`)).data.announcements.map(x => [x.title, x.state]));
  assert.deepEqual(states, { Test: 'draft', Later: 'scheduled', Now: 'ended' });
  assert.equal((await admin.req(`${API}/${data.announcement.id}/publish`, { method: 'POST', body: { published: true } })).status, 400, 'an ended one cannot be published');
  await clear();
});

test('several announcements never compete for the same place', async () => {
  await create({ title: 'Low', priority: 2 }); await create({ title: 'High', priority: 9 });
  await create({ title: 'Hero', position: 'hero', scope: 'site', priority: 6 }); await create({ title: 'Strip', position: 'strip', priority: 3 });
  await create({ title: 'Home floating', position: 'floating', scope: 'home', priority: 4 });
  assert.deepEqual((await shown()).map(a => a.title), ['High', 'Hero'], 'the two most important');
  assert.deepEqual((await shown('about')).map(a => a.title), ['High', 'Strip'], 'homepage-only ones stay on the homepage');
  await admin.req(`${API}/admin/settings`, { method: 'PUT', body: { enabled: true, max_visible: 4, default_timezone: 'Africa/Lagos' } });
  assert.deepEqual((await shown()).map(a => a.title), ['High', 'Hero', 'Home floating', 'Strip']);
  assert.equal((await admin.req(`${API}/admin/all`)).data.announcements.find(a => a.title === 'Low').hidden_by_priority, true);
  await admin.req(`${API}/admin/settings`, { method: 'PUT', body: { enabled: false, max_visible: 4, default_timezone: 'Africa/Lagos' } });
  assert.deepEqual(await shown(), [], 'one switch turns everything off');
  await admin.req(`${API}/admin/settings`, { method: 'PUT', body: { enabled: true, max_visible: 2, default_timezone: 'Africa/Lagos' } });
  await clear();
});

test('edits, publishing and unpublishing show at once', async () => {
  const { id } = (await create({})).data.announcement;
  await admin.req(`${API}/${id}`, { method: 'PUT', body: make({ message: 'Happy New Year' }) });
  assert.equal((await shown())[0].message, 'Happy New Year');
  await admin.req(`${API}/${id}/publish`, { method: 'POST', body: { published: false } });
  assert.deepEqual(await shown(), []);
  await clear();
});

test('input is checked', async () => {
  for (const [more, why] of [[{ title: '' }, 'title'], [{ message: ' ' }, 'message'], [{ text_color: 'red' }, 'colour'], [{ animation: 'explode' }, 'animation'], [{ position: 'left' }, 'position'], [{ scope: 'x' }, 'scope'], [{ link_url: 'javascript:alert(1)' }, 'link'], [{ image_url: 'data:text/html,x' }, 'image'], [{ timezone: 'Mars/Base' }, 'zone'], [{ ends_local: local(-2 * H) }, 'order'], [{ starts_local: '2026-13-01T00:00' }, 'date'], [{ priority: 99 }, 'priority'], [{ starts_local: local(-3 * H), ends_local: local(-2 * H) }, 'already over']]) assert.equal((await create(more)).status, 400, why);
  const { announcement } = (await create({ message: '<b>Hi</b> there', published: false })).data;
  assert.equal(announcement.message, 'bHi/b there');
  await clear();
});

test('only signed-in staff manage announcements', async () => {
  const anon = app.client();
  assert.equal((await create({}, anon)).status, 401);
  assert.equal((await anon.req(`${API}/admin/all`)).status, 401);
  assert.equal((await create({ published: false }, editor)).status, 201, 'editors manage website content');
  assert.equal((await editor.req(`${API}/admin/settings`, { method: 'PUT', body: { enabled: false, max_visible: 1, default_timezone: 'UTC' } })).status, 403);
  assert.equal((await admin.req(API, { method: 'POST', body: make(), noCsrf: true })).status, 403);
});
