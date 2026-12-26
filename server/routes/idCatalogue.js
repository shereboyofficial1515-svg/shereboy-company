// server/routes/idCatalogue.js
// What an ID card is made of: categories, departments, job titles, design templates and
// the card settings. Administrators only. Mounted next to identityAdmin.js.
const express = require('express');
const router = express.Router();
const supabase = require('../database');
const { requireAuth, requireRole } = require('../auth');
const { sanitizeString } = require('../middleware/security');
const { audit, effectiveStatus, isAuthorized } = require('../identityShared');
const { UUID_RE, nowIso, fail, must, handle, receiveImages, storePrivate, dropPrivate, sendPrivate, hasExecutiveAuthority, needAuthority } = require('../identityHttp');
const { mailEnv } = require('../mail/config');
const Layout = require('../../public/admin/card-layout');

router.use(requireAuth, requireRole('admin'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json({ error: 'Not found.' })));

const who = (req) => req.session.user.username;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const COMPANY_COLS = 'company_name, cac_registration_type, cac_number, tagline, brand_primary_color, brand_secondary_color, address, email, phone, logo_url';
const SETTINGS_COLS = 'number_prefix, signatory_name, signatory_title, signature_path, verification_instructions, updated_at';
const VERSION_COLS = 'id, template_id, version, front_path, back_path, layout, created_by, created_at, updated_at';

/** A duplicate name or number becomes a clear message instead of a database error. */
const unique = (result, message) => { if (result.error && result.error.code === '23505') throw fail(409, message); return must(result); };
const countRows = async (table, column, id) => {
  const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).eq(column, id);
  if (error) throw error;
  return count || 0;
};
async function find(table, id, cols, what) {
  const row = must(await supabase.from(table).select(cols).eq('id', id).maybeSingle());
  if (!row) throw fail(404, `${what} not found.`);
  return row;
}
/** An optional link to another record: empty means none. */
async function link(value, table, what) {
  if (value === undefined || value === null || value === '') return null;
  if (!UUID_RE.test(String(value))) throw fail(400, `Choose a valid ${what}.`);
  await find(table, value, 'id', `The ${what}`);
  return value;
}
const versionView = ({ front_path: f, back_path: b, ...v }) => ({ ...v, has_front: !!f, has_back: !!b, layout: Layout.cleanLayout(v.layout, !!(f || b)) });
const settingsView = ({ signature_path: s, ...rest }) => ({ ...rest, has_signature: !!s });

// ---------- Everything the forms need, in one request ----------
router.get('/catalogue', handle(async (req, res) => {
  const [categories, groups, departments, titles, templates, settings, company, authority] = await Promise.all([
    supabase.from('id_categories').select('*').order('sort_order', { ascending: true }).order('name', { ascending: true }),
    supabase.from('department_groups').select('id, name, sort_order').order('sort_order', { ascending: true }).order('name', { ascending: true }),
    supabase.from('departments').select('id, group_id, name, head_card_id, is_active').order('name', { ascending: true }),
    supabase.from('job_titles').select('id, title, category_id, department_id, is_active').order('title', { ascending: true }),
    supabase.from('id_card_templates').select('id, name, description, is_default, is_active, current_version_id, updated_at').order('created_at', { ascending: true }),
    supabase.from('id_card_settings').select(SETTINGS_COLS).eq('id', 1).maybeSingle(),
    supabase.from('company_settings').select(COMPANY_COLS).eq('id', 1).maybeSingle(),
    hasExecutiveAuthority(req.session.user)
  ]);
  const ids = must(templates).map(t => t.current_version_id).filter(Boolean);
  const versions = ids.length ? must(await supabase.from('id_card_template_versions').select(VERSION_COLS).in('id', ids)) : [];
  const heads = must(departments).map(d => d.head_card_id).filter(Boolean);
  const people = heads.length ? must(await supabase.from('company_id_cards').select('id, full_name, staff_id').in('id', heads)) : [];
  const byId = new Map(versions.map(v => [v.id, versionView(v)]));
  res.json({
    categories: must(categories), groups: must(groups),
    departments: departments.data.map(d => ({ ...d, head: people.find(p => p.id === d.head_card_id) || null })),
    job_titles: must(titles),
    templates: templates.data.map(t => ({ ...t, current: byId.get(t.current_version_id) || null })),
    settings: settingsView(must(settings) || {}), company: must(company) || {}, website: mailEnv().baseUrl.replace(/^https?:\/\//, ''), can_authorize: authority
  });
}));

// ---------- ID categories ----------
const FIELD_SETS = ['none', 'executive', 'management', 'contractor'];
function readCategory(b) {
  const months = (v, label, optional) => {
    if (optional && (v === '' || v === null || v === undefined)) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 120) throw fail(400, `${label} must be between 1 and 120 months.`);
    return n;
  };
  const list = Array.isArray(b.classifications) ? b.classifications : [];
  const c = {
    code: String(b.code || '').trim().toUpperCase(), name: sanitizeString(b.name, 60), description: sanitizeString(b.description, 500) || null,
    field_set: FIELD_SETS.includes(b.field_set) ? b.field_set : 'none',
    classifications: [...new Set(list.map(v => sanitizeString(v, 80)).filter(Boolean))].slice(0, 30),
    department_rule: ['optional', 'required', 'hidden'].includes(b.department_rule) ? b.department_rule : 'optional',
    default_validity_months: months(b.default_validity_months, 'The usual validity'), max_validity_months: months(b.max_validity_months, 'The longest validity', true),
    restricted: b.restricted === true, can_sign: b.can_sign === true, can_head_department: b.can_head_department === true,
    accent_color: HEX_RE.test(b.accent_color || '') ? b.accent_color.toLowerCase() : null,
    accent_style: ['none', 'border', 'band'].includes(b.accent_style) ? b.accent_style : 'none',
    sort_order: Number.isInteger(Number(b.sort_order)) ? Math.max(0, Math.min(9999, Number(b.sort_order))) : 100, is_active: b.is_active !== false
  };
  if (c.name.length < 2) throw fail(400, 'Enter a category name.');
  if (!/^[A-Z0-9]{2,8}$/.test(c.code)) throw fail(400, 'The number code is 2 to 8 letters or digits, for example INT for SB-INT-001.');
  if (c.max_validity_months && c.default_validity_months > c.max_validity_months) throw fail(400, 'The usual validity cannot be longer than the longest validity.');
  // Executive cards always go through confirmation, whoever sets up the category
  if (c.field_set === 'executive') c.restricted = true;
  return c;
}
const CATEGORY_TAKEN = 'Another category already uses that name or number code.';

router.post('/categories', handle(async (req, res) => {
  const c = readCategory(req.body || {});
  if (c.restricted || c.can_sign) await needAuthority(req.session.user, 'create a category with executive permissions');
  const row = unique(await supabase.from('id_categories').insert(c).select('*').single(), CATEGORY_TAKEN);
  await audit(req.session.user, 'category_created', { details: `${row.name} (${row.code})` });
  res.status(201).json({ category: row });
}));

router.put('/categories/:id', handle(async (req, res) => {
  const old = await find('id_categories', req.params.id, '*', 'Category');
  const c = readCategory(req.body || {});
  if (old.restricted || c.restricted || old.can_sign || c.can_sign) await needAuthority(req.session.user, 'change a category with executive permissions');
  const used = await countRows('company_id_cards', 'category_id', old.id);
  if (used && c.code !== old.code) throw fail(409, 'The number code cannot change after cards were issued with it.');
  if (used && (c.field_set !== old.field_set || c.restricted !== old.restricted)) throw fail(409, 'The extra section and the executive permission cannot change after cards were issued in this category. Create a new category instead.');
  const row = unique(await supabase.from('id_categories').update({ ...c, updated_at: nowIso() }).eq('id', old.id).select('*').single(), CATEGORY_TAKEN);
  const changed = Object.keys(c).filter(k => JSON.stringify(c[k]) !== JSON.stringify(old[k]));
  await audit(req.session.user, 'category_updated', { details: `${row.name}: ${changed.map(k => k.replace(/_/g, ' ')).join(', ') || 'no changes'}` });
  res.json({ category: row });
}));

router.delete('/categories/:id', handle(async (req, res) => {
  const old = await find('id_categories', req.params.id, 'id, name, restricted', 'Category');
  if (old.restricted) await needAuthority(req.session.user, 'delete this category');
  if (await countRows('company_id_cards', 'category_id', old.id)) throw fail(409, 'Cards were issued in this category, so it cannot be deleted. Turn it off instead.');
  must(await supabase.from('id_categories').delete().eq('id', old.id));
  await audit(req.session.user, 'category_deleted', { details: old.name });
  res.json({ ok: true });
}));

// ---------- Department categories (groups) ----------
const readName = (b, what) => { const name = sanitizeString((b || {}).name, 100); if (name.length < 2) throw fail(400, `Enter the ${what} name.`); return name; };
const order = (v) => (Number.isInteger(Number(v)) ? Math.max(0, Math.min(9999, Number(v))) : 100);

router.post('/department-groups', handle(async (req, res) => {
  const row = unique(await supabase.from('department_groups').insert({ name: readName(req.body, 'department category'), sort_order: order((req.body || {}).sort_order) }).select('id, name, sort_order').single(), 'A department category with that name already exists.');
  await audit(req.session.user, 'department_group_created', { details: row.name });
  res.status(201).json({ group: row });
}));
router.put('/department-groups/:id', handle(async (req, res) => {
  const old = await find('department_groups', req.params.id, 'id, name', 'Department category');
  const row = unique(await supabase.from('department_groups').update({ name: readName(req.body, 'department category'), sort_order: order((req.body || {}).sort_order), updated_at: nowIso() }).eq('id', old.id).select('id, name, sort_order').single(), 'A department category with that name already exists.');
  await audit(req.session.user, 'department_group_updated', { details: `${old.name} to ${row.name}` });
  res.json({ group: row });
}));
router.delete('/department-groups/:id', handle(async (req, res) => {
  const old = await find('department_groups', req.params.id, 'id, name', 'Department category');
  if (await countRows('departments', 'group_id', old.id)) throw fail(409, 'Move or delete the departments in this category first.');
  must(await supabase.from('department_groups').delete().eq('id', old.id));
  await audit(req.session.user, 'department_group_deleted', { details: old.name });
  res.json({ ok: true });
}));

// ---------- Departments ----------
async function readDepartment(b) {
  const name = readName(b, 'department');
  const group = await link(b.group_id, 'department_groups', 'department category');
  if (!group) throw fail(400, 'Choose a department category.');
  return { name, group_id: group, is_active: b.is_active !== false };
}
async function readHead(value) {
  const id = await link(value, 'company_id_cards', 'department head');
  if (!id) return null;
  const card = await find('company_id_cards', id, 'id, full_name, status, issue_date, expiry_date, authorization_status, category_id', 'The department head');
  if (effectiveStatus(card) !== 'active' || !isAuthorized(card)) throw fail(409, 'A department head needs an active ID card.');
  const category = card.category_id ? await find('id_categories', card.category_id, 'name, can_head_department', 'Category') : null;
  if (category && !category.can_head_department) throw fail(409, `Holders of a ${category.name} cannot be department heads. You can change this in the ID category.`);
  return id;
}
const DEPARTMENT_TAKEN = 'A department with that name already exists.';

router.post('/departments', handle(async (req, res) => {
  const d = await readDepartment(req.body || {});
  const row = unique(await supabase.from('departments').insert({ ...d, head_card_id: await readHead((req.body || {}).head_card_id) }).select('id, name').single(), DEPARTMENT_TAKEN);
  await audit(req.session.user, 'department_created', { details: row.name });
  res.status(201).json({ department: row });
}));
router.put('/departments/:id', handle(async (req, res) => {
  const old = await find('departments', req.params.id, 'id, name, head_card_id, is_active', 'Department');
  const d = await readDepartment(req.body || {});
  const chosen = (req.body || {}).head_card_id || null;
  const head = chosen === old.head_card_id ? chosen : await readHead(chosen);
  // The database copies a new name to the cards of this department. Their QR codes are not touched.
  const row = unique(await supabase.from('departments').update({ ...d, head_card_id: head, updated_at: nowIso() }).eq('id', old.id).select('id, name').single(), DEPARTMENT_TAKEN);
  const notes = [d.name !== old.name && `renamed from "${old.name}"`, head !== old.head_card_id && (head ? 'head assigned' : 'head removed'), d.is_active !== old.is_active && (d.is_active ? 'turned on' : 'turned off')].filter(Boolean);
  await audit(req.session.user, 'department_updated', { details: `${row.name}${notes.length ? `: ${notes.join(', ')}` : ''}`, cardId: head !== old.head_card_id ? head : null });
  res.json({ department: row });
}));
router.delete('/departments/:id', handle(async (req, res) => {
  const old = await find('departments', req.params.id, 'id, name', 'Department');
  if (await countRows('company_id_cards', 'department_id', old.id)) throw fail(409, 'ID cards belong to this department, so it cannot be deleted. Turn it off instead, and it will no longer be offered.');
  must(await supabase.from('departments').delete().eq('id', old.id));
  await audit(req.session.user, 'department_deleted', { details: old.name });
  res.json({ ok: true });
}));

// The people in a department, and moving people into or out of it
router.get('/departments/:id/people', handle(async (req, res) => {
  const people = must(await supabase.from('company_id_cards').select('id, full_name, staff_id, job_title, status, issue_date, expiry_date').eq('department_id', req.params.id).neq('status', 'revoked').order('full_name', { ascending: true }).limit(500));
  res.json({ people: people.map(p => ({ ...p, effective_status: effectiveStatus(p) })) });
}));
router.post('/departments/:id/people', handle(async (req, res) => {
  const b = req.body || {};
  const dept = await find('departments', req.params.id, 'id, name, head_card_id, is_active', 'Department');
  if (!UUID_RE.test(String(b.card_id))) throw fail(400, 'Choose a person.');
  const card = await find('company_id_cards', b.card_id, 'id, full_name, status, category_id, department_id', 'Identity record');
  if (card.status === 'revoked') throw fail(409, 'This card was revoked, so it cannot be changed.');
  const category = card.category_id ? await find('id_categories', card.category_id, 'name, restricted, department_rule', 'Category') : null;
  if (category && category.restricted) await needAuthority(req.session.user, 'move an executive');
  const remove = b.remove === true;
  if (remove && card.department_id !== dept.id) throw fail(409, 'This person is no longer in the department.');
  if (remove && category && category.department_rule === 'required') throw fail(409, `A ${category.name} needs a department. Move the person to another department instead.`);
  if (!remove && !dept.is_active) throw fail(409, 'This department is turned off.');
  if (!remove && category && category.department_rule === 'hidden') throw fail(409, `A ${category.name} does not use departments.`);
  must(await supabase.from('company_id_cards').update({ department_id: remove ? null : dept.id, department: remove ? null : dept.name, updated_by: who(req), updated_at: nowIso() }).eq('id', card.id).neq('status', 'revoked'));
  if (remove && dept.head_card_id === card.id) must(await supabase.from('departments').update({ head_card_id: null }).eq('id', dept.id));
  await audit(req.session.user, 'card_updated', { cardId: card.id, details: remove ? `Removed from ${dept.name}` : `Assigned to ${dept.name}` });
  res.json({ ok: true });
}));

// ---------- Job titles ----------
async function readTitle(b) {
  const title = sanitizeString(b.title, 100);
  if (title.length < 2) throw fail(400, 'Enter the job title.');
  return { title, category_id: await link(b.category_id, 'id_categories', 'ID category'), department_id: await link(b.department_id, 'departments', 'department'), is_active: b.is_active !== false };
}
const TITLE_TAKEN = 'That job title already exists for this category and department.';
const TITLE_COLS = 'id, title, category_id, department_id, is_active';

router.post('/job-titles', handle(async (req, res) => {
  const row = unique(await supabase.from('job_titles').insert(await readTitle(req.body || {})).select(TITLE_COLS).single(), TITLE_TAKEN);
  await audit(req.session.user, 'job_title_created', { details: row.title });
  res.status(201).json({ job_title: row });
}));
router.put('/job-titles/:id', handle(async (req, res) => {
  const old = await find('job_titles', req.params.id, TITLE_COLS, 'Job title');
  const t = await readTitle(req.body || {});
  if (t.title !== old.title) {
    // The new wording goes onto every card that uses it, so executive cards need the same authority as editing them
    const { count, error } = await supabase.from('company_id_cards').select('id', { count: 'exact', head: true }).eq('job_title_id', old.id).in('authorization_status', ['pending', 'confirmed']);
    if (error) throw error;
    if (count) await needAuthority(req.session.user, 'rename a job title held by an executive');
  }
  const row = unique(await supabase.from('job_titles').update({ ...t, updated_at: nowIso() }).eq('id', old.id).select(TITLE_COLS).single(), TITLE_TAKEN);
  await audit(req.session.user, 'job_title_updated', { details: old.title === row.title ? row.title : `${old.title} to ${row.title}` });
  res.json({ job_title: row });
}));
router.delete('/job-titles/:id', handle(async (req, res) => {
  const old = await find('job_titles', req.params.id, 'id, title', 'Job title');
  if (await countRows('company_id_cards', 'job_title_id', old.id)) throw fail(409, 'ID cards use this job title, so it cannot be deleted. Turn it off instead.');
  must(await supabase.from('job_titles').delete().eq('id', old.id));
  await audit(req.session.user, 'job_title_deleted', { details: old.title });
  res.json({ ok: true });
}));

// ---------- Card design templates ----------
const ARTWORK_MB = 10;
const receiveArtwork = receiveImages(['front', 'back'], ARTWORK_MB, 'Template artwork');
const TEMPLATE_TAKEN = 'A template with that name already exists.';

/** Stores the artwork, saves the record, and removes the files again if saving fails. */
async function withArtwork(images, save) {
  const stored = {};
  try {
    for (const side of Layout.SIDES) {
      if (!images[side]) continue;
      stored[`${side}_path`] = await storePrivate('card-templates', images[side], 'The template');
      stored[`${side}_mime`] = images[side].mimetype;
    }
    return await save(stored);
  } catch (err) {
    await Promise.all(Layout.SIDES.filter(s => stored[`${s}_path`]).map(s => dropPrivate(stored[`${s}_path`])));
    throw err;
  }
}
const parseLayout = (v) => { try { return JSON.parse(v); } catch { return null; } };

router.post('/templates', receiveArtwork, handle(async (req, res) => {
  const b = req.body || {};
  const name = readName(b, 'template');
  if (!req.images.front && !req.images.back) throw fail(400, 'Upload the front or the back design.');
  const row = await withArtwork(req.images, async (art) => {
    const t = unique(await supabase.from('id_card_templates').insert({ name, description: sanitizeString(b.description, 300) || null, created_by: who(req) }).select('id, name').single(), TEMPLATE_TAKEN);
    const saved = await supabase.from('id_card_template_versions').insert({ template_id: t.id, version: 1, ...art, layout: Layout.cleanLayout(parseLayout(b.layout), true), created_by: who(req) }).select('id').single();
    if (saved.error) { await supabase.from('id_card_templates').delete().eq('id', t.id); throw saved.error; }
    must(await supabase.from('id_card_templates').update({ current_version_id: saved.data.id }).eq('id', t.id));
    return t;
  });
  await audit(req.session.user, 'template_created', { details: row.name });
  res.status(201).json({ template: row });
}));

router.get('/templates/:id', handle(async (req, res) => {
  const t = await find('id_card_templates', req.params.id, 'id, name, description, is_default, is_active, current_version_id', 'Template');
  const versions = must(await supabase.from('id_card_template_versions').select(VERSION_COLS).eq('template_id', t.id).order('version', { ascending: false }));
  res.json({ template: t, versions: versions.map(versionView) });
}));

router.put('/templates/:id', handle(async (req, res) => {
  const b = req.body || {};
  const old = await find('id_card_templates', req.params.id, 'id, name, is_default', 'Template');
  const active = b.is_active !== false;
  if (!active && old.is_default) throw fail(409, 'The default template cannot be turned off. Make another template the default first.');
  const row = unique(await supabase.from('id_card_templates').update({ name: readName(b, 'template'), description: sanitizeString(b.description, 300) || null, is_active: active, updated_by: who(req), updated_at: nowIso() }).eq('id', old.id).select('id, name').single(), TEMPLATE_TAKEN);
  if (Array.isArray(b.category_ids)) {
    const wanted = b.category_ids.filter(id => UUID_RE.test(String(id)));
    must(await supabase.from('id_categories').update({ template_id: null }).eq('template_id', old.id));
    if (active && wanted.length) must(await supabase.from('id_categories').update({ template_id: old.id }).in('id', wanted));
  }
  await audit(req.session.user, 'template_updated', { details: row.name });
  res.json({ template: row });
}));

// New artwork: a new version with the same positions. A side that is not uploaded keeps its artwork.
router.post('/templates/:id/versions', receiveArtwork, handle(async (req, res) => {
  const t = await find('id_card_templates', req.params.id, 'id, name, current_version_id', 'Template');
  if (!req.images.front && !req.images.back) throw fail(400, 'Upload a new front or back design.');
  const [latest] = must(await supabase.from('id_card_template_versions').select('version').eq('template_id', t.id).order('version', { ascending: false }).limit(1));
  const current = t.current_version_id ? await find('id_card_template_versions', t.current_version_id, 'front_path, front_mime, back_path, back_mime, layout', 'Version') : { layout: null };
  const version = (latest ? latest.version : 0) + 1;
  const saved = await withArtwork(req.images, async (art) => unique(await supabase.from('id_card_template_versions')
    .insert({ ...current, ...art, layout: Layout.cleanLayout(current.layout, true), template_id: t.id, version, created_by: who(req) }).select('id').single(), 'Someone else changed this template at the same moment. Please try again.'));
  must(await supabase.from('id_card_templates').update({ current_version_id: saved.id, updated_by: who(req), updated_at: nowIso() }).eq('id', t.id));
  await audit(req.session.user, 'template_replaced', { details: `${t.name}: version ${version}` });
  res.status(201).json({ version });
}));

router.post('/templates/:id/restore', handle(async (req, res) => {
  const t = await find('id_card_templates', req.params.id, 'id, name', 'Template');
  const id = String((req.body || {}).version_id);
  const v = UUID_RE.test(id) ? await find('id_card_template_versions', id, 'id, template_id, version', 'Version') : null;
  if (!v || v.template_id !== t.id) throw fail(404, 'Version not found.');
  must(await supabase.from('id_card_templates').update({ current_version_id: v.id, updated_by: who(req), updated_at: nowIso() }).eq('id', t.id));
  await audit(req.session.user, 'template_restored', { details: `${t.name}: version ${v.version}` });
  res.json({ ok: true });
}));

router.put('/templates/:id/layout', handle(async (req, res) => {
  const t = await find('id_card_templates', req.params.id, 'id, name, current_version_id', 'Template');
  if ((req.body || {}).version_id !== t.current_version_id) throw fail(409, 'This template was changed while you were editing it. Reload it and try again.');
  const layout = Layout.cleanLayout((req.body || {}).layout, true);
  const covered = Layout.blocked(layout);
  if (covered.length) throw fail(400, `${covered.map(c => `${c.label} (${c.side})`).join(', ')} would be covered by the ${Layout.ATTACHMENTS[layout.attachment.type].toLowerCase()}. Move ${covered.length > 1 ? 'them' : 'it'} out of the marked area.`);
  must(await supabase.from('id_card_template_versions').update({ layout, updated_by: who(req), updated_at: nowIso() }).eq('id', t.current_version_id));
  await audit(req.session.user, 'template_positioned', { details: t.name });
  res.json({ layout });
}));

router.post('/templates/:id/default', handle(async (req, res) => {
  const t = await find('id_card_templates', req.params.id, 'id, name, is_active', 'Template');
  if (!t.is_active) throw fail(409, 'Turn this template on before making it the default.');
  must(await supabase.from('id_card_templates').update({ is_default: false }).eq('is_default', true).neq('id', t.id));
  must(await supabase.from('id_card_templates').update({ is_default: true, updated_by: who(req), updated_at: nowIso() }).eq('id', t.id));
  await audit(req.session.user, 'template_default', { details: t.name });
  res.json({ ok: true });
}));

router.get('/template-artwork/:id/:side(front|back)', handle(async (req, res) => {
  const { side } = req.params;
  const v = await find('id_card_template_versions', req.params.id, `${side}_path, ${side}_mime`, 'Version');
  if (!v[`${side}_path`]) throw fail(404, 'No artwork for this side.');
  await sendPrivate(res, v[`${side}_path`], v[`${side}_mime`]);
}));

// ---------- Card settings: number prefix, authorized signatory, instructions ----------
router.put('/card-settings', receiveImages(['signature'], 3, 'The signature'), handle(async (req, res) => {
  // The signature authorizes every card, so this needs the same authority as an executive position
  await needAuthority(req.session.user, 'change the authorized signatory and card settings');
  const b = req.body || {};
  const prefix = String(b.number_prefix || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{1,6}$/.test(prefix)) throw fail(400, 'The number prefix is 1 to 6 letters or digits, for example SB.');
  const instructions = sanitizeString(b.verification_instructions, 200);
  if (instructions.length < 5) throw fail(400, 'Write short verification instructions for the back of the card.');
  const old = must(await supabase.from('id_card_settings').select(SETTINGS_COLS).eq('id', 1).maybeSingle()) || {};
  const path = req.images.signature ? await storePrivate('card-signature', req.images.signature, 'The signature') : null;
  const next = {
    number_prefix: prefix, signatory_name: sanitizeString(b.signatory_name, 100) || null, signatory_title: sanitizeString(b.signatory_title, 100) || null, verification_instructions: instructions,
    ...(path ? { signature_path: path, signature_mime: req.images.signature.mimetype } : (b.remove_signature === 'true' ? { signature_path: null, signature_mime: null } : {})),
    updated_by: who(req), updated_at: nowIso()
  };
  const { data, error } = await supabase.from('id_card_settings').update(next).eq('id', 1).select(SETTINGS_COLS).single();
  if (error) { if (path) await dropPrivate(path); throw error; }
  if (old.signature_path && old.signature_path !== data.signature_path) await dropPrivate(old.signature_path);
  await audit(req.session.user, 'card_settings_updated', { details: [`Prefix ${prefix}`, `signatory ${data.signatory_name || 'not set'}`, path && 'signature replaced'].filter(Boolean).join(', ') });
  res.json({ settings: settingsView(data) });
}));

router.get('/card-settings/signature', handle(async (req, res) => {
  const s = must(await supabase.from('id_card_settings').select('signature_path, signature_mime').eq('id', 1).maybeSingle());
  if (!s || !s.signature_path) throw fail(404, 'No signature uploaded.');
  await sendPrivate(res, s.signature_path, s.signature_mime);
}));

module.exports = router;
