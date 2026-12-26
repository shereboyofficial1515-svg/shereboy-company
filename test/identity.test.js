// test/identity.test.js — run with: npm test
// Identity verification, end to end: the real server in production mode against an
// in-memory database and storage stand-in, and a fake Resend. Nothing real is touched.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const { startFakeResend } = require('./support/fake-resend');
const { corporateSeed, STAFF, TITLES, DEPTS } = require('./support/corporate-seed');

const PORT = 11101; const DB_PORT = 11102; const PORT2 = 11103; const DB2_PORT = 11104;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = `http://127.0.0.1:${DB_PORT}`;
const PASSWORD = crypto.randomBytes(12).toString('hex');
const SECRET = 'z'.repeat(48);
// The shared module derives its keys from the same test secret as the server below
Object.assign(process.env, { IDENTITY_TOKEN_SECRET: SECRET, SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: 'k' });
const shared = require('../server/identityShared');

const procs = [];
let resend; let admin; let editor;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rows = async (t) => (await fetch(`${DB}/__db`).then(r => r.json()))[t];
const patchDb = (t, filter, body) => fetch(`${DB}/rest/v1/${t}?${filter}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
let ipN = 0;
const visitor = () => { ipN += 1; return `198.51.100.${ipN % 250}`; };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(60)]);
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

function client() {
  let cookie = ''; let csrf = ''; const ip = visitor();
  const req = async (p, { method = 'GET', body, form, noCsrf } = {}) => {
    const h = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': ip };
    if (cookie) h.Cookie = cookie;
    if (method !== 'GET' && !noCsrf) h['X-CSRF-Token'] = csrf;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(BASE + p, { method, headers: h, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const buf = Buffer.from(await r.arrayBuffer()); let data; try { data = JSON.parse(buf.toString()); } catch { data = null; }
    return { status: r.status, data, buf, headers: r.headers };
  };
  return { req, async login(u, p) { const r = await req('/api/auth/login', { method: 'POST', body: { username: u, password: p } }); csrf = r.data.csrfToken || ''; return r; } };
}
const cardForm = (fields = {}, photo = PNG) => {
  const fd = new FormData();
  Object.entries({ full_name: 'Ada Example', category_id: STAFF, job_title_id: TITLES['Software Engineer'], department_id: DEPTS.Engineering, issue_date: day(-10), expiry_date: day(300), ...fields }).forEach(([k, v]) => fd.append(k, v));
  if (photo) fd.append('photo', new Blob([photo], { type: 'image/png' }), 'me.png');
  return fd;
};
const register = async (fields, photo) => admin.req('/api/identity-admin/cards', { method: 'POST', form: cardForm(fields, photo) });
const tokenOf = async (id) => shared.decryptToken((await rows('company_id_cards')).find(c => c.id === id).token_encrypted);

async function solve(ip) {
  const c = await fetch(`${BASE}/api/identity/challenge`, { headers: { 'X-Forwarded-For': ip } }).then(r => r.json());
  for (let n = 0; n < c.max; n += 1) if (crypto.createHash('sha256').update(`${c.salt}.${n}`).digest('hex') === c.challenge) return { salt: c.salt, challenge: c.challenge, signature: c.signature, number: n };
  throw new Error('unsolvable');
}
let mailN = 0;
async function ask(fields = {}, { ip = visitor(), bot } = {}) {
  mailN += 1;
  const body = { name: 'Rita Requester', email: `rita${mailN}@example.com`, organization: 'Example Ltd', relationship: 'Client', reason: 'business', purpose: 'Confirming who visited our office.', consent: true, bot_check: bot === undefined ? await solve(ip) : bot, ...fields };
  const r = await fetch(`${BASE}/api/identity/requests`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json(), email: body.email };
}
const requestRow = async (reference) => (await rows('verification_requests')).find(r => r.reference === reference);
const decide = (id, body) => admin.req(`/api/identity-admin/requests/${id}/decision`, { method: 'POST', body });
const mailTo = (to) => resend.state.emails.filter(m => m.to.includes(to));
async function waitFor(fn, what) { for (let i = 0; i < 80; i += 1) { const v = await fn(); if (v) return v; await sleep(50); } throw new Error(`timed out waiting for ${what}`); }
const linkIn = (mail) => /\/verify\/result\/([\w-]+)/.exec(mail.html)[1];
const result = (token) => fetch(`${BASE}/api/identity/result`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': visitor() }, body: JSON.stringify({ token }) }).then(async r => ({ status: r.status, data: await r.json() }));

before(async () => {
  resend = await startFakeResend();
  const seed = path.join(os.tmpdir(), `identity-seed-${process.pid}.json`);
  fs.writeFileSync(seed, JSON.stringify({
    ...corporateSeed(),
    company_settings: [{ id: 1, email: 'support@shereboytechltd.site', phone: '0701 000 0000' }],
    __relations: { verification_requests: { company_id_cards: 'card_id' }, verification_audit_logs: { company_id_cards: 'card_id', verification_requests: 'request_id' } }
  }));
  const run = (args) => procs.push(spawn(process.execPath, args, { stdio: 'ignore' }));
  run([path.join(__dirname, 'support', 'mock-db.js'), seed, String(DB_PORT)]);
  run([path.join(__dirname, 'support', 'mock-db.js'), seed, String(DB2_PORT), '--unmigrated']);
  const start = (port, db) => procs.push(spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'production', PORT: String(port), SESSION_SECRET: 'y'.repeat(48), IDENTITY_TOKEN_SECRET: SECRET,
      SUPABASE_URL: `http://127.0.0.1:${db}`, SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_STORAGE_BUCKET: 'shereboy-media', SUPABASE_PRIVATE_BUCKET: 'shereboy-private',
      ADMIN_USERNAME: 'testadmin', ADMIN_PASSWORD_HASH: bcrypt.hashSync(PASSWORD, 4),
      RESEND_API_KEY: 're_test_only', RESEND_BASE_URL: resend.url, RESEND_FROM_EMAIL: 'SHEREBOY TECH LTD <support@shereboytechltd.site>',
      BLOG_API_BASE_URL: 'http://127.0.0.1:9', AFFILIATE_API_BASE_URL: 'http://127.0.0.1:9', SERVICE_WAKE_WINDOW_SECONDS: '1'
    },
    stdio: 'ignore'
  }));
  start(PORT, DB_PORT); start(PORT2, DB2_PORT);
  for (const p of [PORT, PORT2]) for (let i = 0; ; i += 1) { try { await fetch(`http://127.0.0.1:${p}/robots.txt`); break; } catch (e) { if (i > 250) throw new Error('server did not start'); await sleep(100); } }
  admin = client();
  assert.equal((await admin.login('testadmin', PASSWORD)).status, 200);
  assert.equal((await admin.req('/api/admin/users', { method: 'POST', body: { username: 'id.editor', password: 'editor-pass-123', role: 'editor' } })).status, 201);
  editor = client();
  assert.equal((await editor.login('id.editor', 'editor-pass-123')).status, 200);
});
after(() => { procs.forEach(p => p.kill()); if (resend) resend.close(); });

// ---------- Registration and QR codes ----------
test('an administrator registers a person: unique ID, private photo, hashed and encrypted token', async () => {
  const r = await register();
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const { card } = r.data;
  assert.match(card.staff_id, /^SB-STF-\d{3}$/);
  assert.equal(card.effective_status, 'active');
  const row = (await rows('company_id_cards')).find(c => c.id === card.id);
  const token = await tokenOf(card.id);
  assert.match(token, shared.TOKEN_RE);
  assert.equal(row.token_hash, shared.hashToken(token));
  assert.ok(!JSON.stringify(row).includes(token), 'the token itself is not in the database');
  for (const secret of ['token', 'photo_path', 'hash']) assert.ok(!Object.keys(card).some(k => k !== 'token_issued_at' && k.includes(secret)), `${secret} is not sent to the browser`);
  const photo = await admin.req(`/api/identity-admin/cards/${card.id}/photo`);
  assert.ok(photo.buf.equals(PNG));
  assert.equal((await fetch(`${DB}/storage/v1/object/public/shereboy-private/${row.photo_path}`)).status, 400, 'not publicly readable');
});

test('registration is validated', async () => {
  for (const [fields, photo, why] of [[{ full_name: '' }, PNG, 'name'], [{ job_title_id: '' }, PNG, 'title'], [{ category_id: '' }, PNG, 'category'], [{ department_id: 'x' }, PNG, 'department'], [{ issue_date: '2026-02-31' }, PNG, 'date'], [{ expiry_date: day(-20) }, PNG, 'expiry before issue'], [{ staff_id: 'STL-CUSTOM-1' }, PNG, 'a number cannot be typed in'], [{}, null, 'photo'], [{}, Buffer.from('<html>not an image</html>'), 'fake image']]) {
    assert.equal((await register(fields, photo)).status, 400, why);
  }
});

test('every QR code is unique, and holds only the address of the verification page', async () => {
  const [a, b] = [(await register()).data.card, (await register()).data.card];
  const [ta, tb] = [await tokenOf(a.id), await tokenOf(b.id)];
  assert.notEqual(ta, tb);
  const png = await admin.req(`/api/identity-admin/cards/${a.id}/qr.png`);
  assert.match(png.headers.get('content-disposition'), new RegExp(`${a.staff_id}-qr\\.png`));
  const expected = await QRCode.toBuffer(`https://shereboytechltd.site/verify/${ta}`, { errorCorrectionLevel: 'M', margin: 4, width: 1024 });
  assert.ok(png.buf.equals(expected), 'the code encodes exactly the public address');
  assert.match((await admin.req(`/api/identity-admin/cards/${a.id}/qr.svg`)).buf.toString(), /^<svg/);
});

test('search by name, ID number and status', async () => {
  const c = (await register({ full_name: 'Zubairu Findme' })).data.card;
  const find = async (q) => (await admin.req(`/api/identity-admin/cards?${q}`)).data.cards.map(x => x.id);
  assert.deepEqual(await find('q=findme'), [c.id]);
  assert.deepEqual(await find(`q=${c.staff_id}`), [c.id]);
  const old = (await register({ issue_date: day(-50), expiry_date: day(-5) })).data.card;
  assert.ok((await find('status=expired')).includes(old.id));
  assert.ok(!(await find('status=active')).includes(old.id));
});

// ---------- Access ----------
test('nobody but an administrator reaches the admin API', async () => {
  const { card } = (await register()).data;
  const anon = client();
  for (const [p, method] of [['/overview'], ['/cards'], [`/cards/${card.id}`], [`/cards/${card.id}/photo`], [`/cards/${card.id}/qr.png`], ['/requests'], ['/audit'], ['/cards', 'POST'], [`/cards/${card.id}/status`, 'POST'], [`/requests/${card.id}/decision`, 'POST']]) {
    const opts = { method: method || 'GET', ...(method ? { body: {} } : {}) };
    assert.equal((await anon.req(`/api/identity-admin${p}`, opts)).status, 401, `anonymous ${p}`);
    assert.equal((await editor.req(`/api/identity-admin${p}`, opts)).status, 403, `editor ${p}`);
  }
  assert.equal((await admin.req(`/api/identity-admin/cards/${card.id}/status`, { method: 'POST', body: { status: 'revoked', reason: 'forged' }, noCsrf: true })).status, 403, 'writes need the CSRF token');
});

// ---------- Public pages ----------
test('scanning reveals nothing: a real, a revoked and an invented code give the same page', async () => {
  const { card } = (await register({ full_name: 'Secret Person', job_title_id: TITLES['Hidden Role'] })).data;
  const token = await tokenOf(card.id);
  const open = async (t) => { const r = await fetch(`${BASE}/verify/${t}`); return { r, html: await r.text() }; };
  const { r, html } = await open(token);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(html, /noindex/);
  assert.ok(html.includes('id="verifyForm"') && html.includes('Submit Verification Request'));
  for (const s of ['Secret Person', 'Hidden Role', card.staff_id, token]) assert.ok(!html.includes(s), `${s} is not in the page`);
  assert.equal((await open(shared.newToken())).html, html, 'an unknown code looks identical');
  await admin.req(`/api/identity-admin/cards/${card.id}/status`, { method: 'POST', body: { status: 'revoked', reason: 'Left' } });
  assert.equal((await open(token)).html, html, 'a revoked code looks identical');
});

test('the verification page is part of the website', async () => {
  const html = await fetch(`${BASE}/verify`).then(r => r.text());
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.ok(html.includes('id="vfStaffId"') && html.includes('/js/verify.js'));
  for (const label of ['Employment verification', 'Business transaction', 'Partnership or collaboration', 'Professional identification', 'Security purposes', 'General identity confirmation', 'Other']) assert.ok(html.includes(`>${label}</option>`), label);
  const home = await fetch(`${BASE}/`).then(r => r.text());
  assert.ok(home.includes('id="verify-identity"') && home.includes('href="/verify"') && !home.includes('/js/verify.js'));
  assert.ok((await fetch(`${BASE}/sitemap.xml`).then(r => r.text())).includes('/verify</loc>'));
  assert.equal((await fetch(`${BASE}/verify/short`, { redirect: 'manual' })).headers.get('location'), '/verify');
});

// ---------- Requests ----------
test('a request is validated, saved, confirmed by email, and gives nothing away', async () => {
  const { card } = (await register()).data;
  for (const [fields, key] of [[{ name: '' }, 'name'], [{ email: 'nope' }, 'email'], [{ relationship: '' }, 'relationship'], [{ reason: 'constructor' }, 'reason'], [{ reason: 'other' }, 'reason_other'], [{ purpose: 'short' }, 'purpose'], [{ consent: false }, 'consent'], [{ staff_id: '' }, 'staff_id']]) {
    const r = await ask({ staff_id: card.staff_id, ...fields }, { bot: null });
    assert.equal(r.status, 400, key);
    assert.ok(r.data.errors[key], key);
  }
  const good = await ask({ token: await tokenOf(card.id), reason: 'other', reason_other: 'Building access' });
  assert.equal(good.status, 201, JSON.stringify(good.data));
  assert.match(good.data.reference, /^VR-\d{8}-[2-9A-HJKMNP-Z]{6}$/);
  assert.equal(good.data.message, 'Your verification request has been received successfully. Our verification team will review your request and send the result to your email address.');
  const row = await requestRow(good.data.reference);
  assert.equal(row.card_id, card.id);
  assert.equal(row.status, 'pending');
  assert.equal(row.lookup_method, 'qr');
  const unknown = await ask({ staff_id: 'STL-0000-NOBODY' });
  assert.equal(unknown.status, 201);
  assert.deepEqual(Object.keys(unknown.data), Object.keys(good.data), 'an unknown number gets the same answer');
  assert.equal((await ask({ staff_id: ` ${card.staff_id.toLowerCase()} ` })).status, 201);
  const mail = await waitFor(async () => mailTo(good.email)[0], 'confirmation');
  assert.ok(mail.subject.includes(good.data.reference));
  assert.ok(!mail.html.includes(card.full_name) && !mail.html.includes(card.staff_id));
  await waitFor(async () => (await requestRow(good.data.reference)).confirmation_status === 'sent', 'recorded status');
});

test('bots, double submits and floods are stopped', async () => {
  const { card } = (await register()).data;
  const ip = visitor();
  assert.equal((await ask({ staff_id: card.staff_id }, { bot: null })).data.code, 'BOT_CHECK');
  const bot = await solve(ip);
  assert.equal((await ask({ staff_id: card.staff_id }, { ip, bot: { ...bot, number: bot.number + 1 } })).data.code, 'BOT_CHECK', 'wrong answer');
  assert.equal((await ask({ staff_id: card.staff_id }, { ip, bot: { ...bot, salt: `9${bot.salt}` } })).data.code, 'BOT_CHECK', 'changed puzzle');
  const first = await ask({ staff_id: card.staff_id, email: 'twice@example.com' }, { ip, bot });
  assert.equal(first.status, 201);
  assert.equal((await ask({ staff_id: card.staff_id }, { ip, bot })).data.code, 'BOT_CHECK', 'a puzzle works once');
  const again = await ask({ staff_id: card.staff_id, email: 'Twice@example.com' }, { ip });
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.reference, first.data.reference);
  assert.equal((await ask({ staff_id: card.staff_id, email: 'twice@example.com' })).data.reference, undefined, 'the reference is not told to someone else');
  const both = await Promise.all([1, 2].map(() => ask({ staff_id: card.staff_id, email: 'race@example.com' })));
  assert.deepEqual(both.map(r => r.status).sort(), [200, 201], 'simultaneous submits save one request');

  const ids = Array.from({ length: 6 }, (_, i) => `STL-FLOOD-${i}`);
  const statuses = []; for (const staff_id of ids) statuses.push((await ask({ staff_id, email: 'victim@example.com' })).status);
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429], 'one inbox cannot be flooded');
  const same = visitor(); let last;
  for (let i = 0; i < 11; i += 1) last = await ask({}, { ip: same, bot: null });
  assert.equal(last.status, 429, 'per-address rate limit');
});

test('the hidden field flags a request without losing it, and sends no email', async () => {
  const { card } = (await register()).data;
  const r = await ask({ staff_id: card.staff_id, website: 'http://spam.example' });
  assert.equal(r.status, 201);
  const row = await requestRow(r.data.reference);
  assert.equal(row.suspected_spam, true);
  assert.equal(row.confirmation_status, 'not_sent');
  await sleep(300);
  assert.equal(mailTo(r.email).length, 0);
});

// ---------- Decisions, emails and results ----------
test('approval: checked by a person, emailed, and shown only through the private link', async () => {
  const { card } = (await register({ full_name: 'Bola Verified', job_title_id: TITLES['Project Manager'] })).data;
  const r = await ask({ token: await tokenOf(card.id) });
  const row = await requestRow(r.data.reference);
  const listed = (await admin.req('/api/identity-admin/requests?status=pending')).data.requests.find(x => x.id === row.id);
  assert.equal(listed.card.full_name, 'Bola Verified');
  assert.equal((await admin.req(`/api/identity-admin/requests/${row.id}/review`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await requestRow(r.data.reference)).status, 'under_review');
  assert.equal((await admin.req(`/api/identity-admin/requests/${row.id}/notes`, { method: 'POST', body: { note: 'Called HR: internal-remark' } })).status, 201);
  assert.equal((await decide(row.id, { decision: 'approve' })).status, 400, 'the match must be confirmed');
  const ok = await decide(row.id, { decision: 'approve', confirm_match: true });
  assert.deepEqual([ok.status, ok.data.emailed], [200, true]);
  assert.equal((await decide(row.id, { decision: 'reject', reason: 'declined' })).status, 409, 'a decision is final');

  const mail = mailTo(r.email).find(m => m.subject === 'SHEREBOY TECH LTD – Identity Verification Completed');
  for (const s of [r.data.reference, 'Identity verified', 'support@shereboytechltd.site']) assert.ok(mail.html.includes(s), s);
  for (const s of ['Bola Verified', 'Project Manager', card.staff_id, 'internal-remark']) assert.ok(!mail.html.includes(s), `${s} is not in the email`);
  const token = linkIn(mail);
  assert.ok(!JSON.stringify(await rows('verification_results')).includes(token), 'only the hash of the link is stored');

  const seen = await result(token);
  assert.equal(seen.data.status, 'verified');
  assert.deepEqual([seen.data.name, seen.data.position, seen.data.staffId, seen.data.reference], ['Bola Verified', 'Project Manager', card.staff_id, r.data.reference]);
  assert.deepEqual(Object.keys(seen.data).sort(), ['date', 'name', 'position', 'reference', 'staffId', 'status'], 'no photo, contacts or notes');
  const page = await fetch(`${BASE}/verify/result/${token}`);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(!(await page.text()).includes('Bola Verified'));

  for (const other of [r.data.reference, row.id, shared.newToken(), token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'), '']) assert.equal((await result(other)).status, 404, 'no other value opens a result');

  assert.equal((await admin.req(`/api/identity-admin/requests/${row.id}/email`, { method: 'POST', body: {} })).status, 200);
  const newest = linkIn(mailTo(r.email).at(-1));
  assert.notEqual(newest, token);
  assert.equal((await result(token)).status, 404, 'sending again replaces the link');
  assert.equal((await result(newest)).data.status, 'verified');

  assert.equal((await admin.req(`/api/identity-admin/requests/${row.id}/complete`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await requestRow(r.data.reference)).status, 'completed');
  assert.equal((await result(newest)).data.status, 'verified');

  // The card is suspended afterwards: the same link stops vouching for it
  await admin.req(`/api/identity-admin/cards/${card.id}/status`, { method: 'POST', body: { status: 'suspended', reason: 'Lost' } });
  const later = await result(newest);
  assert.equal(later.data.status, 'not_verified');
  assert.ok(!JSON.stringify(later.data).includes('Bola'));

  await patchDb('verification_results', `request_id=eq.${row.id}`, { token_expires_at: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await result(newest)).status, 404, 'links expire');
});

test('rejection: polite email and result, with no details about anyone', async () => {
  const { card } = (await register({ full_name: 'Chi Private' })).data;
  const r = await ask({ staff_id: card.staff_id });
  const row = await requestRow(r.data.reference);
  assert.equal((await decide(row.id, { decision: 'reject', reason: 'because' })).status, 400);
  assert.equal((await decide(row.id, { decision: 'reject', reason: 'insufficient' })).status, 200);
  const mail = mailTo(r.email).find(m => m.subject === 'SHEREBOY TECH LTD – Verification Result');
  assert.ok(mail.html.includes(r.data.reference) && mail.html.includes('Identity not verified') && !mail.html.includes('Chi Private'));
  const { data } = await result(linkIn(mail));
  assert.deepEqual([data.status, data.reference, Object.keys(data).sort()], ['not_verified', r.data.reference, ['date', 'explanation', 'reference', 'status']]);
});

test('suspended, revoked, expired, not-yet-valid and unknown cards can never be approved', async () => {
  const setStatus = (id, status) => admin.req(`/api/identity-admin/cards/${id}/status`, { method: 'POST', body: { status, reason: 'Test reason' } });
  const cases = [
    ['suspended', {}, (id) => setStatus(id, 'suspended')], ['revoked', {}, (id) => setStatus(id, 'revoked')],
    ['expired', { issue_date: day(-50), expiry_date: day(-3) }], ['not valid until', { issue_date: day(5), expiry_date: day(50) }]
  ];
  for (const [word, fields, change] of cases) {
    const { card } = (await register(fields)).data;
    const r = await ask({ token: await tokenOf(card.id) });
    if (change) assert.equal((await change(card.id)).status, 200);
    const row = await requestRow(r.data.reference);
    const d = await decide(row.id, { decision: 'approve', confirm_match: true });
    assert.equal(d.status, 409, word);
    assert.match(d.data.error, new RegExp(word));
    assert.equal((await rows('verification_results')).filter(x => x.request_id === row.id).length, 0);
    assert.equal((await rows('verification_audit_logs')).filter(x => x.request_id === row.id && x.action === 'approval_blocked').length, 1);
    if (word !== 'not valid until') assert.equal((await admin.req(`/api/identity-admin/cards/${card.id}/qr.png`)).status, 409, 'and cannot be printed');
  }
  const unknown = await requestRow((await ask({ token: shared.newToken() })).data.reference);
  assert.equal((await decide(unknown.id, { decision: 'approve', confirm_match: true })).status, 409);
});

test('suspend, reactivate, edit, new QR code, and revocation is final', async () => {
  const { card } = (await register({ full_name: 'Dele Cycle' })).data;
  const status = (body) => admin.req(`/api/identity-admin/cards/${card.id}/status`, { method: 'POST', body });
  const edit = (fields) => admin.req(`/api/identity-admin/cards/${card.id}`, { method: 'PUT', form: cardForm({ full_name: 'Dele Cycle', ...fields }, null) });
  assert.equal((await status({ status: 'suspended' })).status, 400, 'a reason is needed');
  assert.equal((await status({ status: 'suspended', reason: 'Lost card' })).data.card.effective_status, 'suspended');
  assert.equal((await status({ status: 'suspended', reason: 'Lost card' })).status, 409);
  assert.equal((await status({ status: 'active' })).data.card.effective_status, 'active');
  assert.equal((await edit({ job_title_id: TITLES['Team Lead'] })).data.card.job_title, 'Team Lead');
  const old = await tokenOf(card.id);
  assert.equal((await admin.req(`/api/identity-admin/cards/${card.id}/reissue`, { method: 'POST', body: {} })).status, 200);
  assert.notEqual(await tokenOf(card.id), old);
  assert.equal((await requestRow((await ask({ token: old })).data.reference)).card_id, null, 'the old code no longer belongs to the card');
  assert.equal((await status({ status: 'revoked', reason: 'Left the company' })).status, 200);
  for (const s of ['active', 'suspended', 'revoked']) assert.equal((await status({ status: s, reason: 'Undo please' })).status, 409, `revoked to ${s}`);
  assert.equal((await edit({ job_title_id: TITLES['Project Manager'] })).status, 409);
  const log = (await admin.req(`/api/identity-admin/cards/${card.id}`)).data.log.map(l => l.action);
  for (const a of ['card_created', 'card_suspended', 'card_reactivated', 'card_updated', 'qr_reissued', 'card_revoked']) assert.ok(log.includes(a), a);
});

test('two administrators deciding at once produce one decision and one email', async () => {
  const { card } = (await register()).data;
  const r = await ask({ staff_id: card.staff_id });
  const { id } = await requestRow(r.data.reference);
  const out = await Promise.all([decide(id, { decision: 'approve', confirm_match: true }), decide(id, { decision: 'reject', reason: 'declined' })]);
  assert.deepEqual(out.map(o => o.status).sort(), [200, 409]);
  const results = (await rows('verification_results')).filter(x => x.request_id === id);
  assert.equal(results.length, 1);
  assert.equal((await requestRow(r.data.reference)).status, results[0].outcome === 'verified' ? 'approved' : 'rejected');
});

test('a failed email never loses the decision, is reported, and can be sent again', async () => {
  const { card } = (await register()).data;
  const r = await ask({ staff_id: card.staff_id });
  const { id } = await requestRow(r.data.reference);
  await waitFor(async () => (await requestRow(r.data.reference)).confirmation_status === 'sent', 'confirmation');
  await sleep(200); // let the notification to the company finish
  resend.state.mode = '403'; resend.state.failTimes = 1;
  const d = await decide(id, { decision: 'approve', confirm_match: true });
  resend.state.mode = 'ok'; resend.state.failTimes = 0;
  assert.deepEqual([d.status, d.data.emailed], [200, false]);
  assert.equal((await admin.req(`/api/identity-admin/requests/${id}`)).data.result.email_status, 'failed');
  assert.equal((await admin.req(`/api/identity-admin/requests/${id}/email`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await result(linkIn(mailTo(r.email).at(-1)))).data.status, 'verified');
});

test('the audit log never holds tokens or requesters\' contact details', async () => {
  const log = JSON.stringify(await rows('verification_audit_logs'));
  assert.ok(!log.includes('@example.com'));
  for (const c of await rows('company_id_cards')) assert.ok(!log.includes(shared.decryptToken(c.token_encrypted)));
  assert.ok((await admin.req('/api/identity-admin/audit')).data.total > 20);
});

test('before the database update, the site works and says what is missing', async () => {
  const base2 = `http://127.0.0.1:${PORT2}`;
  assert.equal((await fetch(`${base2}/`)).status, 200);
  assert.equal((await fetch(`${base2}/verify`)).status, 200);
  const login = await fetch(`${base2}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ username: 'testadmin', password: PASSWORD }) });
  const r = await fetch(`${base2}/api/identity-admin/overview`, { headers: { Cookie: login.headers.get('set-cookie').split(';')[0], 'X-Forwarded-Proto': 'https' } });
  assert.deepEqual([r.status, (await r.json()).code], [409, 'MIGRATION_REQUIRED']);
});
