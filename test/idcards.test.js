// test/idcards.test.js — run with: npm test
// ID categories, departments, job titles, card registration, templates and card settings.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, png, form, day } = require('./support/harness');
const { corporateSeed, CEO, EXEC, MGT, STAFF, CON, GROUP, DEPTS, TITLES } = require('./support/corporate-seed');
const Layout = require('../public/admin/card-layout');

const API = '/api/identity-admin';
const OLD = { id: '00000000-0000-4000-8000-000000000099', staff_id: 'STL-2026-ABCDEF', full_name: 'Old Card', job_title: 'Old Title', department: 'Old Department', issue_date: day(-9), expiry_date: day(90), token_hash: 'old', token_encrypted: 'x', created_by: 'a', created_at: '2026-12-01T00:00:00Z' };
let app; let root; let admin; let editor;
const send = (who, method, p, body) => who.req(API + p, { method, body: body || {} });
const card = async (fields = {}, who = root, photo = png()) => who.req(`${API}/cards`, { method: 'POST', form: form({ full_name: 'Ada Example', category_id: STAFF, job_title_id: TITLES['Software Engineer'], issue_date: day(-5), expiry_date: day(100), ...fields }, { photo }) });
const edit = (c, fields = {}, who = root) => who.req(`${API}/cards/${c.id}`, { method: 'PUT', form: form(Object.fromEntries(Object.entries({ full_name: c.full_name, category_id: c.category_id, job_title_id: c.job_title_id, department_id: c.department_id || '', issue_date: c.issue_date, expiry_date: c.expiry_date, classification: c.classification || '', is_signatory: String(c.is_signatory), ...fields }))) });
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.data)); return r.data; };
const no = (r, status, re) => { assert.equal(r.status, status, JSON.stringify(r.data)); if (re) assert.match(r.data.error, re); };
const ceo = (fields = {}, who) => card({ category_id: CEO, job_title_id: TITLES['Chief Executive Officer'], classification: 'Chief Executive', ...fields }, who);
const row = async (id) => (await app.rows('company_id_cards')).find(c => c.id === id);

before(async () => {
  app = await start({ port: 11121, dbPort: 11122, seed: {
    ...corporateSeed(), company_id_cards: [OLD], company_settings: [{ id: 1, company_name: 'SHEREBOY TECH LTD', cac_number: '9364652', tagline: 'Test tagline.' }],
    __relations: { verification_requests: { company_id_cards: 'card_id' }, verification_audit_logs: { company_id_cards: 'card_id', verification_requests: 'request_id' } }
  } });
  root = app.client(); ok(await root.login('testadmin'));
  for (const [username, role] of [['plain.admin', 'admin'], ['some.editor', 'editor']]) ok(await root.req('/api/admin/users', { method: 'POST', body: { username, password: 'password-123', role } }), 201);
  admin = app.client(); ok(await admin.login('plain.admin', 'password-123'));
  editor = app.client(); ok(await editor.login('some.editor', 'password-123'));
});
after(stop);

test('each category numbers its own cards in sequence, also when several are registered at once', async () => {
  const people = [[{}, 'STF'], [{ category_id: MGT, job_title_id: TITLES['General Manager'], classification: 'General Manager' }, 'MGT'], [{ category_id: CON, job_title_id: TITLES['External Consultant'], classification: 'Freelancer' }, 'CON'],
    [{ category_id: EXEC, job_title_id: TITLES['Executive Director'], classification: 'Executive Director' }, 'EXEC'], [{ category_id: CEO, job_title_id: TITLES['Chief Executive Officer'], classification: 'Chief Executive' }, 'CEO']];
  for (const [fields, code] of people) assert.equal(ok(await card(fields), 201).card.staff_id, `SB-${code}-001`);
  const many = await Promise.all([1, 2, 3, 4].map(() => card()));
  assert.deepEqual(many.map(r => ok(r, 201).card.staff_id).sort(), ['SB-STF-002', 'SB-STF-003', 'SB-STF-004', 'SB-STF-005']);
  no(await card({ staff_id: 'SB-STF-001' }), 400, /automatically/);
  const tokens = (await app.rows('company_id_cards')).map(c => c.token_hash);
  assert.equal(new Set(tokens).size, tokens.length, 'every QR token is different');
});

test('the form follows the category: departments, job titles, extra fields and validity', async () => {
  const c = ok(await card({ classification: 'Ignored', executive_number: 'X9', is_signatory: 'true', contractor_organization: 'Ignored' }), 201).card;
  assert.deepEqual([c.department, c.classification, c.executive_number, c.is_signatory, c.contractor_organization], [null, null, null, false, null], 'fields of other categories are not saved');
  no(await card({ job_title_id: TITLES['Chief Executive Officer'] }), 400, /job title/);
  no(await card({ job_title_id: TITLES['Sound Engineer'], department_id: DEPTS.Engineering }), 400, /job title/);
  assert.equal(ok(await card({ job_title_id: TITLES['Sound Engineer'], department_id: DEPTS['Music Production'] }), 201).card.department, 'Music Production');
  no(await card({ department_id: DEPTS['Closed Department'] }), 400, /department/);
  no(await card({ category_id: MGT, job_title_id: TITLES['General Manager'] }), 400, /management designation/);
  const contractor = { category_id: CON, job_title_id: TITLES['External Consultant'], classification: 'External Consultant' };
  no(await card({ ...contractor, expiry_date: day(500) }), 400, /12 months/);
  const con = ok(await card({ ...contractor, contractor_organization: 'Example Studio', contract_reference: 'Website 2' }), 201).card;
  assert.deepEqual([con.contractor_organization, con.contract_reference], ['Example Studio', 'Website 2']);
  assert.equal(ok(await card({ employee_number: 'HR-77' }), 201).card.employee_number, 'HR-77');
  no(await card({ employee_number: 'hr-77' }), 409, /already belongs/);
});

test('an executive category gives no authority by itself', async () => {
  no(await ceo({}, admin), 403, /authorized for executive/);
  const c = ok(await ceo({ designation: 'Founder', executive_number: 'EX-1', appointment_date: '2026-02-24', office: 'Office of the CEO', is_signatory: 'true' }), 201).card;
  assert.deepEqual([c.authorization_status, c.classification, c.department, c.is_signatory, c.office], ['pending', 'Chief Executive', null, true, 'Office of the CEO']);
  no(await send(root, 'POST', `/cards/${c.id}/print`, { format: 'pdf' }), 409, /not been confirmed/);
  no(await root.req(`${API}/cards/${c.id}/qr.png`), 409, /not been confirmed/);
  assert.equal((await root.req(`${API}/cards/${c.id}/qr.png?preview=1`)).status, 200);
  no(await send(admin, 'POST', `/cards/${c.id}/authorization`, { decision: 'confirm', seen_at: c.updated_at }), 403);
  no(await send(root, 'POST', `/cards/${c.id}/authorization`, { decision: 'confirm', seen_at: 'older' }), 409, /changed since/);
  const done = ok(await send(root, 'POST', `/cards/${c.id}/authorization`, { decision: 'confirm', seen_at: c.updated_at })).card;
  assert.deepEqual([done.authorization_status, done.authorized_by], ['confirmed', 'testadmin']);
  ok(await send(root, 'POST', `/cards/${c.id}/print`, { format: 'pdf' }));
  // Changing what was confirmed needs a new confirmation; changing the expiry date does not
  assert.equal(ok(await edit(done, { designation: 'Founder', executive_number: 'EX-1', appointment_date: '2026-02-24', office: 'Office of the CEO', expiry_date: day(200) })).card.authorization_status, 'confirmed');
  assert.equal(ok(await edit(done, { full_name: 'Someone Else' })).card.authorization_status, 'pending');
  // Any administrator can stop a lost card at once, but not bring it back
  for (const [status, code] of [['suspended', 200], ['active', 403], ['revoked', 403]]) assert.equal((await send(admin, 'POST', `/cards/${c.id}/status`, { status, reason: 'Lost' })).status, code, status);
  no(await edit(done, {}, admin), 403); no(await send(admin, 'POST', `/cards/${c.id}/reissue`), 403);
});

test('only the main administrator hands out executive authority, and it cannot be taken over', async () => {
  const { users } = ok(await root.req('/api/admin/users'));
  const plain = users.find(u => u.username === 'plain.admin');
  no(await admin.req(`/api/admin/users/${plain.id}`, { method: 'PUT', body: { executive_authority: true } }), 403);
  ok(await root.req('/api/admin/users', { method: 'POST', body: { username: 'chief.admin', password: 'password-123', role: 'admin' } }), 201);
  const chief = ok(await root.req('/api/admin/users')).users.find(u => u.username === 'chief.admin');
  ok(await root.req(`/api/admin/users/${chief.id}`, { method: 'PUT', body: { role: 'admin', executive_authority: true } }));
  no(await admin.req(`/api/admin/users/${chief.id}`, { method: 'PUT', body: { password: 'stolen-123456' } }), 403, /main administrator/);
  no(await admin.req(`/api/admin/users/${chief.id}`, { method: 'DELETE' }), 403);
  const c = app.client(); await c.login('chief.admin', 'password-123');
  assert.equal(ok(await c.req(`${API}/catalogue`)).can_authorize, true);
  assert.equal(ok(await admin.req(`${API}/catalogue`)).can_authorize, false);
  const issued = ok(await ceo({}, c), 201).card;
  ok(await send(c, 'POST', `/cards/${issued.id}/authorization`, { decision: 'confirm', seen_at: issued.updated_at }));
});

test('new categories need no code change; used ones keep their number code', async () => {
  const intern = { code: 'int', name: 'Intern ID', description: 'Interns', field_set: 'none', classifications: [], department_rule: 'required', default_validity_months: 3, max_validity_months: '', can_head_department: false };
  const { category } = ok(await send(admin, 'POST', '/categories', intern), 201);
  no(await send(admin, 'POST', '/categories', intern), 409, /already uses/);
  no(await send(admin, 'POST', '/categories', { ...intern, code: 'X Y' }), 400);
  no(await send(admin, 'POST', '/categories', { ...intern, code: 'VIP', name: 'VIP', field_set: 'executive' }), 403);
  const title = ok(await send(admin, 'POST', '/job-titles', { title: 'Intern', category_id: category.id }), 201).job_title;
  no(await card({ category_id: category.id, job_title_id: title.id }), 400, /Choose a department/);
  assert.equal(ok(await card({ category_id: category.id, job_title_id: title.id, department_id: DEPTS.Engineering }), 201).card.staff_id, 'SB-INT-001');
  no(await send(admin, 'PUT', `/categories/${category.id}`, { ...intern, code: 'ITN' }), 409, /number code/);
  no(await send(admin, 'DELETE', `/categories/${category.id}`), 409);
  ok(await send(admin, 'PUT', `/categories/${category.id}`, { ...intern, is_active: false }));
  no(await card({ category_id: category.id, job_title_id: title.id, department_id: DEPTS.Engineering }), 400, /turned off/);
  no(await send(admin, 'PUT', `/categories/${CEO}`, { ...intern, code: 'CEO', name: 'CEO ID' }), 403);
});

test('departments: create, rename, assign people and a head, turn off, delete', async () => {
  const group = ok(await send(admin, 'POST', '/department-groups', { name: 'New Ventures' }), 201).group;
  const { department } = ok(await send(admin, 'POST', '/departments', { name: 'Robotics', group_id: group.id }), 201);
  no(await send(admin, 'POST', '/departments', { name: 'robotics', group_id: group.id }), 409);
  no(await send(admin, 'POST', '/departments', { name: 'No Group' }), 400);
  const c = ok(await card({ full_name: 'Head Person' }), 201).card;
  const token = (await row(c.id)).token_hash;
  ok(await send(admin, 'POST', `/departments/${department.id}/people`, { card_id: c.id }));
  const save = (more) => send(admin, 'PUT', `/departments/${department.id}`, { name: 'Robotics & Automation', group_id: group.id, ...more });
  ok(await save({ head_card_id: c.id }));
  const after = await row(c.id);
  assert.deepEqual([after.department, after.staff_id, after.token_hash], ['Robotics & Automation', c.staff_id, token], 'the card follows the new name with the same number and QR code');
  const listed = ok(await root.req(`${API}/catalogue`)).departments.find(d => d.id === department.id);
  assert.equal(listed.head.full_name, 'Head Person');
  no(await send(admin, 'DELETE', `/departments/${department.id}`), 409, /belong to this department/);
  no(await send(admin, 'DELETE', `/department-groups/${group.id}`), 409);
  const contractor = ok(await card({ category_id: CON, job_title_id: TITLES['External Consultant'], classification: 'Freelancer', issue_date: day(-1), expiry_date: day(60) }), 201).card;
  no(await save({ head_card_id: contractor.id }), 409, /cannot be department heads/);
  ok(await send(admin, 'POST', `/cards/${c.id}/status`, { status: 'revoked', reason: 'Left' }));
  assert.equal((await app.rows('departments')).find(d => d.id === department.id).head_card_id, null, 'a revoked card is no longer the head');
  const empty = ok(await send(admin, 'POST', '/departments', { name: 'Short Lived', group_id: GROUP }), 201).department;
  ok(await send(admin, 'DELETE', `/departments/${empty.id}`));
});

test('job titles: rename follows to cards, used ones cannot be deleted', async () => {
  const t = ok(await send(admin, 'POST', '/job-titles', { title: 'Tester', category_id: STAFF }), 201).job_title;
  no(await send(admin, 'POST', '/job-titles', { title: 'tester', category_id: STAFF }), 409);
  const c = ok(await card({ job_title_id: t.id }), 201).card;
  ok(await send(admin, 'PUT', `/job-titles/${t.id}`, { title: 'QA Engineer', category_id: STAFF }));
  assert.equal((await row(c.id)).job_title, 'QA Engineer');
  no(await send(admin, 'DELETE', `/job-titles/${t.id}`), 409);
  no(await send(admin, 'PUT', `/job-titles/${TITLES['Chief Executive Officer']}`, { title: 'Supreme Leader', category_id: CEO }), 403);
});

test('number, category and QR code survive every edit', async () => {
  const c = ok(await card({ department_id: DEPTS.Engineering }), 201).card;
  const before = await row(c.id);
  ok(await edit(c, { full_name: 'New Name', job_title_id: TITLES['Team Lead'], department_id: DEPTS['Music Production'] }));
  const after = await row(c.id);
  assert.deepEqual([after.staff_id, after.token_hash, after.token_encrypted, after.full_name, after.department], [before.staff_id, before.token_hash, before.token_encrypted, 'New Name', 'Music Production']);
  no(await edit(c, { category_id: MGT }), 409, /cannot change/);
  const a = await root.req(`${API}/cards/${c.id}/qr.png`); const b = await root.req(`${API}/cards/${c.id}/qr.png`);
  assert.ok(a.buf.equals(b.buf), 'downloading again gives the same code');
});

test('a card from before this update can be completed without a new number', async () => {
  const c = OLD;
  const kept = ok(await edit({ ...c, category_id: STAFF, job_title_id: '' }, { full_name: 'Same Person' })).card;
  assert.deepEqual([kept.staff_id, kept.job_title, kept.department, kept.category_id], [c.staff_id, 'Old Title', 'Old Department', STAFF]);
});

test('the dashboard counts and filters', async () => {
  const o = ok(await admin.req(`${API}/overview`));
  assert.equal(o.categories.reduce((n, c) => n + c.count, 0), o.cards.total);
  assert.equal(o.cards.unconfirmed, (await app.rows('company_id_cards')).filter(c => c.authorization_status === 'pending' && c.status !== 'revoked').length);
  const list = async (q) => ok(await admin.req(`${API}/cards?limit=100&${q}`)).cards;
  assert.ok((await list(`category_id=${MGT}`)).every(c => c.category_id === MGT));
  assert.ok((await list(`department_id=${DEPTS.Engineering}`)).every(c => c.department === 'Engineering'));
  assert.ok((await list('department_id=none')).every(c => !c.department_id));
  assert.ok((await list('job_title=General%20Manager')).length >= 1);
  assert.equal((await list('q=hr-77')).length, 1);
  assert.equal((await list(`created_from=${day(2)}`)).length, 0);
  assert.ok((await list(`expires_from=${day(150)}`)).every(c => c.expiry_date >= day(150)));
  assert.ok((await list(`expires_to=${day(70)}`)).every(c => c.expiry_date <= day(70)));
});

test('templates: upload, position, replace, restore, assign, default', async () => {
  const [front, back, newer] = [png(), png(), png()];
  no(await root.req(`${API}/templates`, { method: 'POST', form: form({ name: 'Empty' }) }), 400);
  no(await root.req(`${API}/templates`, { method: 'POST', form: form({ name: 'Fake' }, { front: Buffer.from('<svg/>') }) }), 400);
  const { template } = ok(await root.req(`${API}/templates`, { method: 'POST', form: form({ name: 'Company 2027' }, { front, back }) }), 201);
  const get = async () => ok(await root.req(`${API}/templates/${template.id}`));
  let t = await get();
  assert.deepEqual([t.versions.length, t.versions[0].version, t.versions[0].has_back], [1, 1, true]);
  assert.ok((await root.req(`${API}/template-artwork/${t.versions[0].id}/front`)).buf.equals(front));
  assert.ok(!JSON.stringify(t).includes('card-templates/'), 'storage paths stay on the server');

  const layout = structuredClone(t.versions[0].layout);
  layout.front.photo = { on: true, x: 10, y: 20, w: 20, h: 25 }; layout.front.evil = { on: true };
  layout.back.qr.w = 5; layout.back.qr.h = 5; layout.front.full_name.color = 'url(x)';
  const save = (l, v) => send(root, 'PUT', `/templates/${template.id}/layout`, { version_id: v || t.versions[0].id, layout: l });
  const saved = ok(await save(layout)).layout;
  assert.deepEqual([saved.front.photo.x, saved.front.evil, saved.back.qr.w, saved.front.full_name.color], [10, undefined, Layout.QR_MIN, '#0b0f17']);
  layout.front.photo.y = 2;
  no(await save(layout), 400, /Passport photograph \(front\).*lanyard/);

  ok(await root.req(`${API}/templates/${template.id}/versions`, { method: 'POST', form: form({}, { front: newer }) }), 201);
  t = await get();
  assert.deepEqual([t.versions.map(v => v.version), t.versions[0].layout.front.photo.x], [[2, 1], 10], 'positions carry over');
  assert.ok((await root.req(`${API}/template-artwork/${t.versions[0].id}/front`)).buf.equals(newer));
  assert.ok((await root.req(`${API}/template-artwork/${t.versions[0].id}/back`)).buf.equals(back), 'the side that was not replaced is kept');
  no(await save(saved, t.versions[1].id), 409, /changed while/);
  ok(await send(root, 'POST', `/templates/${template.id}/restore`, { version_id: t.versions[1].id }));
  assert.equal((await get()).template.current_version_id, t.versions[1].id);

  ok(await send(root, 'POST', `/templates/${template.id}/default`));
  no(await send(root, 'PUT', `/templates/${template.id}`, { name: 'Company 2027', is_active: false }), 409);
  const second = ok(await root.req(`${API}/templates`, { method: 'POST', form: form({ name: 'Executive 2027' }, { back }) }), 201).template;
  ok(await send(root, 'PUT', `/templates/${second.id}`, { name: 'Executive 2027', category_ids: [CEO, EXEC] }));
  ok(await send(root, 'POST', `/templates/${second.id}/default`));
  const cat = ok(await root.req(`${API}/catalogue`));
  assert.deepEqual(cat.templates.filter(x => x.is_default).map(x => x.id), [second.id], 'one default');
  assert.deepEqual(cat.categories.filter(c => c.template_id === second.id).map(c => c.code), ['CEO', 'EXEC']);
});

test('starting layouts keep the lanyard area free and items inside the safe margin', () => {
  for (const uploaded of [true, false]) {
    const l = Layout.cleanLayout(null, uploaded);
    assert.deepEqual(Layout.blocked(l), []);
    assert.deepEqual(Layout.nearEdge(l), []);
    assert.deepEqual(Layout.cleanLayout(l, uploaded), l, 'cleaning a clean layout changes nothing');
  }
  assert.deepEqual([Layout.CARD.w, Layout.CARD.h], [54, 85.6]);
});

test('signatory and card settings need executive authority, and the signature stays private', async () => {
  const fields = { number_prefix: 'SB', signatory_name: 'Test Signatory', signatory_title: 'CEO', verification_instructions: 'Scan to verify.' };
  const put = (who, more = {}, files) => who.req(`${API}/card-settings`, { method: 'PUT', form: form({ ...fields, ...more }, files) });
  no(await put(admin), 403);
  const signature = png();
  assert.equal(ok(await put(root, {}, { signature })).settings.has_signature, true);
  assert.ok((await root.req(`${API}/card-settings/signature`)).buf.equals(signature));
  no(await put(root, { number_prefix: 'S B' }), 400);
  assert.ok(!(await fetch(`${app.base}/api/company`).then(r => r.text())).includes('Test Signatory'), 'the public company record does not show it');
  assert.equal(ok(await put(root, { remove_signature: 'true' })).settings.has_signature, false);
});

test('the company profile holds the card details once, and checks colours', async () => {
  const put = (body) => root.req('/api/company', { method: 'PUT', body });
  ok(await put({ tagline: 'New tagline.', brand_primary_color: '#0ea5e9', cac_registration_type: 'Test type' }));
  no(await put({ brand_primary_color: 'blue' }), 400);
  const { company } = ok(await root.req(`${API}/catalogue`));
  assert.deepEqual([company.tagline, company.cac_number, company.cac_registration_type], ['New tagline.', '9364652', 'Test type']);
});

test('editors and visitors reach none of it, and writes need the CSRF token', async () => {
  const anon = app.client();
  for (const [method, p] of [['GET', '/catalogue'], ['POST', '/categories'], ['POST', '/departments'], ['DELETE', `/departments/${DEPTS.Engineering}`], ['POST', '/job-titles'], ['POST', '/templates'], ['PUT', '/card-settings'], ['GET', '/card-settings/signature'], ['POST', `/cards/${CEO}/authorization`]]) {
    const opts = { method, ...(method === 'GET' ? {} : { body: {} }) };
    assert.equal((await anon.req(API + p, opts)).status, 401, `anonymous ${p}`);
    assert.equal((await editor.req(API + p, opts)).status, 403, `editor ${p}`);
  }
  assert.equal((await root.req(`${API}/departments`, { method: 'POST', body: { name: 'Forged', group_id: GROUP }, noCsrf: true })).status, 403);
});

test('every action is in the audit log', async () => {
  const actions = new Set((await app.rows('verification_audit_logs')).map(l => l.action));
  for (const a of ['card_created', 'card_updated', 'card_suspended', 'card_revoked', 'card_downloaded', 'position_confirmed', 'category_created', 'category_updated', 'department_created', 'department_updated', 'department_deleted', 'job_title_created', 'job_title_updated', 'template_created', 'template_positioned', 'template_replaced', 'template_restored', 'template_default', 'card_settings_updated']) assert.ok(actions.has(a), a);
});

test('between the two database updates, the dashboard says which one is missing', async () => {
  const old = await start({ port: 11123, dbPort: 11124, seed: { company_settings: [{ id: 1, company_name: 'X' }] }, dbArgs: ['--before-corporate'] });
  const c = old.client(); ok(await c.login('testadmin'));
  for (const p of ['/overview', '/catalogue', '/cards']) { const r = await c.req(API + p); assert.deepEqual([r.status, r.data.code], [409, 'MIGRATION_REQUIRED'], p); }
  assert.equal((await c.req('/api/admin/users')).status, 200);
  ok(await c.req('/api/company', { method: 'PUT', body: { company_name: 'Y', tagline: 'not there yet' } }));
  assert.equal((await fetch(`${old.base}/verify`)).status, 200);
  assert.deepEqual((await c.req('/api/announcements')).data, { announcements: [], next_change_at: null });
});
