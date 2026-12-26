// server/routes/identityAdmin.js
// ID Card Management and Verification Requests. Administrators only: editors are refused
// here, not just in the browser. Cards and requests are never deleted, and every action
// is written to verification_audit_logs.
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const router = express.Router();
const supabase = require('../database');
const { requireAuth, requireRole } = require('../auth');
const { sanitizeString } = require('../middleware/security');
const { PRIVATE_BUCKET, bucketProblem } = require('../uploadStore');
const { getSettings, fromHeader } = require('../mail/config');
const { getResend } = require('../mail/resendClient');
const identityMail = require('../identityMail');
const errorLog = require('../errorLog');
const {
  REASONS, REQUEST_STATUSES, CARD_STATUSES, REJECTIONS, today, effectiveStatus, isAuthorized, newToken, hashToken,
  encryptToken, decryptToken, verifyUrl, audit
} = require('../identityShared');
const { UUID_RE, nowIso, fail, must, handle, receiveImages, storePrivate, dropPrivate, sendPrivate, needAuthority } = require('../identityHttp');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Tokens, hashes and storage paths are left out of everything sent to the browser
const CARD_COLS = `id, staff_id, category_id, department_id, job_title_id, full_name, job_title, department, employee_number, issue_date, expiry_date, status, status_reason, status_changed_at,
  classification, designation, executive_number, appointment_date, office, is_signatory, contractor_organization, contract_reference, authorization_status, authorized_by, authorized_at,
  photo_path, token_issued_at, created_by, updated_by, created_at, updated_at`.replace(/\s+/g, ' ');
const REQUEST_COLS = 'id, reference, card_id, lookup_method, submitted_staff_id, requester_name, requester_email, requester_organization, relationship, reason, reason_other, purpose, consent_at, status, suspected_spam, confirmation_status, confirmation_error, reviewed_by, completed_at, created_at';
const RESULT_COLS = 'request_id, outcome, rejection_reason, decided_by, decided_at, token_expires_at, email_status, email_error, email_sent_at';

router.use(requireAuth, requireRole('admin'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json({ error: 'Not found.' })));

const paging = (q) => { const page = Math.max(parseInt(q.page, 10) || 1, 1); const limit = Math.min(Math.max(parseInt(q.limit, 10) || 20, 1), 100); return { page, limit, from: (page - 1) * limit, to: page * limit - 1 }; };
const searchTerm = (v) => String(v || '').replace(/[%,()*\\"]/g, ' ').trim().slice(0, 80);
const cardView = ({ photo_path: photo, ...c }) => ({ ...c, has_photo: !!photo, effective_status: effectiveStatus(c) });
const receivePhoto = receiveImages(['photo'], 5, 'The passport photograph');
const storePhoto = (cardId, file) => storePrivate(`identity/${cardId}`, file, 'The photograph');

// ---------- Reading the form ----------
const realDate = (v) => { const t = DATE_RE.test(v) ? new Date(`${v}T00:00:00Z`) : null; return !!t && !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v; };
/** The date `months` later, or the last day of that month when it is shorter. */
function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
const byId = async (table, id, cols) => (UUID_RE.test(String(id || '')) ? must(await supabase.from(table).select(cols).eq('id', id).maybeSingle()) : null);

/**
 * Checks everything on the form against the chosen category. `card` is the record being
 * edited: choices it already has stay valid even if they were turned off since.
 */
async function readDetails(b, category, card) {
  const text = (k, n) => sanitizeString(b[k], n) || null;
  const d = {
    full_name: sanitizeString(b.full_name, 100), employee_number: text('employee_number', 40), issue_date: String(b.issue_date || ''), expiry_date: String(b.expiry_date || ''),
    classification: null, designation: null, executive_number: null, appointment_date: null, office: null, is_signatory: false, contractor_organization: null, contract_reference: null
  };
  if (d.full_name.length < 2) throw fail(400, 'Enter the person\'s full name.');

  if (category.department_rule === 'hidden' || !b.department_id) {
    if (category.department_rule === 'required') throw fail(400, `Choose a department. A ${category.name} needs one.`);
    // A card from before departments existed keeps its written department until one is chosen
    d.department_id = null; d.department = card && !card.department_id && category.department_rule !== 'hidden' ? card.department : null;
  } else {
    const dept = await byId('departments', b.department_id, 'id, name, is_active');
    if (!dept || (!dept.is_active && !(card && card.department_id === dept.id))) throw fail(400, 'Choose a department from the list.');
    d.department_id = dept.id; d.department = dept.name;
  }

  const title = await byId('job_titles', b.job_title_id, 'id, title, category_id, department_id, is_active');
  if (title) {
    const same = card && card.job_title_id === title.id;
    const fits = title.is_active && (!title.category_id || title.category_id === category.id) && (!title.department_id || title.department_id === d.department_id);
    if (!same && !fits) throw fail(400, 'That job title is not available for this ID category and department.');
    d.job_title_id = title.id; d.job_title = title.title;
  } else if (card && !card.job_title_id && !b.job_title_id) {
    d.job_title_id = null; d.job_title = card.job_title;
  } else throw fail(400, 'Choose a job title.');

  for (const [k, label] of [['issue_date', 'issue date'], ['expiry_date', 'expiry date']]) if (!realDate(d[k])) throw fail(400, `Enter a valid ${label}.`);
  if (d.expiry_date <= d.issue_date) throw fail(400, 'The expiry date must be after the issue date.');
  const longest = category.max_validity_months && addMonths(d.issue_date, category.max_validity_months);
  if (longest && d.expiry_date > longest && !(card && card.expiry_date === d.expiry_date && card.issue_date === d.issue_date)) throw fail(400, `A ${category.name} can be valid for up to ${category.max_validity_months} months, so until ${longest}.`);

  const set = category.field_set;
  if (set !== 'none') {
    d.classification = text('classification', 80);
    const known = category.classifications.includes(d.classification) || (card && card.classification === d.classification);
    if (category.classifications.length && !known) throw fail(400, { executive: 'Choose the executive classification.', management: 'Choose the management designation.', contractor: 'Choose the contractor type.' }[set]);
  }
  if (set === 'executive' || set === 'management') {
    d.office = text('office', 120);
    d.appointment_date = text('appointment_date', 10);
    if (d.appointment_date && !realDate(d.appointment_date)) throw fail(400, 'Enter a valid appointment date.');
  }
  if (set === 'executive') { d.designation = text('designation', 100); d.executive_number = text('executive_number', 40); }
  if (set === 'contractor') { d.contractor_organization = text('contractor_organization', 120); d.contract_reference = text('contract_reference', 120); }
  d.is_signatory = category.can_sign && (b.is_signatory === 'true' || b.is_signatory === true);
  return d;
}
async function getCategory(id) {
  const c = await byId('id_categories', id, '*');
  if (!c) throw fail(400, 'Choose an ID category.');
  return c;
}
/** Editing, revoking or re-issuing an executive's card needs executive authority. */
async function guardExecutive(req, card, what) {
  if (!card.category_id) return null;
  const category = await getCategory(card.category_id);
  if (category.restricted) await needAuthority(req.session.user, what);
  return category;
}
const TAKEN = 'That staff ID number or executive ID number already belongs to another card.';

async function getCard(id, extra = '') {
  const card = must(await supabase.from('company_id_cards').select(CARD_COLS + extra).eq('id', id).maybeSingle());
  if (!card) throw fail(404, 'Identity record not found.');
  return card;
}

// ---------- Overview ----------
router.get('/overview', handle(async (req, res) => {
  const day = today();
  const count = async (q) => { const { count: n, error } = await q; if (error) throw error; return n || 0; };
  const cards = () => supabase.from('company_id_cards').select('id', { count: 'exact', head: true });
  const requests = (s) => supabase.from('verification_requests').select('id', { count: 'exact', head: true }).eq('status', s);
  // A HEAD request carries no error text, so a missing table or column is detected with normal ones
  must(await supabase.from('company_id_cards').select('id, category_id').limit(1));
  const categories = must(await supabase.from('id_categories').select('id, name, code, is_active').order('sort_order', { ascending: true }));
  const [total, active, expired, suspended, revoked, unconfirmed, byStatus, byCategory] = await Promise.all([
    count(cards()), count(cards().eq('status', 'active').lte('issue_date', day).gte('expiry_date', day)),
    count(cards().eq('status', 'active').lt('expiry_date', day)), count(cards().eq('status', 'suspended')), count(cards().eq('status', 'revoked')),
    count(cards().eq('authorization_status', 'pending').neq('status', 'revoked')),
    Promise.all(REQUEST_STATUSES.map(s => count(requests(s)))), Promise.all(categories.map(c => count(cards().eq('category_id', c.id))))
  ]);
  res.json({
    cards: { total, active, expired, suspended, revoked, unconfirmed },
    categories: categories.map((c, i) => ({ id: c.id, name: c.name, code: c.code, count: byCategory[i] })).filter((c, i) => c.count || categories[i].is_active),
    requests: Object.fromEntries(REQUEST_STATUSES.map((s, i) => [s, byStatus[i]])),
    storageProblem: await bucketProblem(PRIVATE_BUCKET, false).catch(err => err.message),
    emailReady: !!(getResend() && fromHeader(await getSettings()))
  });
}));

// ---------- Identity cards ----------
router.get('/cards', handle(async (req, res) => {
  const { page, limit, from, to } = paging(req.query);
  const f = req.query;
  let q = supabase.from('company_id_cards').select(CARD_COLS, { count: 'exact' });
  const day = today();
  const s = CARD_STATUSES.includes(f.status) ? f.status : '';
  if (s === 'suspended' || s === 'revoked') q = q.eq('status', s);
  else if (s) {
    q = q.eq('status', 'active');
    if (s === 'expired') q = q.lt('expiry_date', day);
    if (s === 'upcoming') q = q.gt('issue_date', day);
    if (s === 'active') q = q.lte('issue_date', day).gte('expiry_date', day);
  }
  for (const k of ['category_id', 'department_id']) {
    if (f[k] === 'none') q = q.is(k, null);
    else if (UUID_RE.test(String(f[k]))) q = q.eq(k, f[k]);
  }
  if (f.job_title) q = q.eq('job_title', String(f.job_title).slice(0, 100));
  if (f.authorization === 'pending') q = q.eq('authorization_status', 'pending');
  // Days are calendar days in Nigeria (UTC+1 all year)
  if (realDate(String(f.created_from))) q = q.gte('created_at', new Date(`${f.created_from}T00:00:00+01:00`).toISOString());
  if (realDate(String(f.created_to))) q = q.lte('created_at', new Date(`${f.created_to}T23:59:59.999+01:00`).toISOString());
  if (realDate(String(f.expires_from))) q = q.gte('expiry_date', f.expires_from);
  if (realDate(String(f.expires_to))) q = q.lte('expiry_date', f.expires_to);
  const term = searchTerm(f.q);
  if (term) q = q.or(`full_name.ilike.%${term}%,staff_id.ilike.%${term}%,employee_number.ilike.%${term}%`);
  const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
  if (error) throw error;
  res.json({ cards: data.map(cardView), total: count || 0, page, limit });
}));

router.post('/cards', receivePhoto, handle(async (req, res) => {
  const b = req.body || {};
  const category = await getCategory(b.category_id);
  if (!category.is_active) throw fail(400, `${category.name} is turned off. Choose another category.`);
  if (category.restricted) await needAuthority(req.session.user, `issue a ${category.name}`);
  if (category.can_sign && b.is_signatory === 'true') await needAuthority(req.session.user, 'name an authorized signatory');
  if (b.staff_id) throw fail(400, 'Company ID numbers are generated automatically.');
  const details = await readDetails(b, category, null);
  const file = req.images.photo;
  if (!file) throw fail(400, 'Upload a passport photograph.');
  const id = crypto.randomUUID();
  const token = newToken();
  const encrypted = encryptToken(token);
  const photo = await storePhoto(id, file);
  // The database gives the next number of the category, so two registrations never share one
  const { data: card, error } = await supabase.from('company_id_cards').insert({
    id, category_id: category.id, ...details, status: 'active', photo_path: photo, photo_mime: file.mimetype,
    authorization_status: category.restricted ? 'pending' : 'not_applicable',
    token_hash: hashToken(token), token_encrypted: encrypted, created_by: req.session.user.username
  }).select(CARD_COLS).single();
  if (error) { await dropPrivate(photo); throw error.code === '23505' ? fail(409, TAKEN) : error; }
  await audit(req.session.user, 'card_created', { cardId: id, details: `${card.staff_id} (${category.name}), valid ${card.issue_date} to ${card.expiry_date}` });
  res.status(201).json({ card: cardView(card) });
}));

router.get('/cards/:id', handle(async (req, res) => {
  const card = await getCard(req.params.id);
  const [requests, log] = await Promise.all([
    supabase.from('verification_requests').select('id, reference, status, created_at').eq('card_id', card.id).order('created_at', { ascending: false }).limit(10),
    supabase.from('verification_audit_logs').select('id, action, actor, details, created_at').eq('card_id', card.id).order('created_at', { ascending: false }).limit(30)
  ]);
  res.json({ card: cardView(card), requests: must(requests), log: must(log) });
}));

// A confirmed executive position covers exactly what was confirmed: a change to any of these needs a new confirmation
const CONFIRMED_FIELDS = ['full_name', 'job_title', 'classification', 'designation', 'office', 'executive_number', 'is_signatory'];

router.put('/cards/:id', receivePhoto, handle(async (req, res) => {
  const b = req.body || {};
  const card = await getCard(req.params.id);
  if (card.status === 'revoked') throw fail(409, 'A revoked card cannot be edited. Register the person again to issue a new one.');
  if (card.category_id && b.category_id && b.category_id !== card.category_id) throw fail(409, 'The ID category is part of the company ID number, so it cannot change. Revoke this card and register the person in the new category.');
  const category = await getCategory(card.category_id || b.category_id);
  if (category.restricted) await needAuthority(req.session.user, `edit a ${category.name}`);
  const details = await readDetails(b, category, card);
  if (details.is_signatory !== card.is_signatory) await needAuthority(req.session.user, 'name an authorized signatory');
  if (!card.category_id) details.category_id = category.id;
  const changed = Object.keys(details).filter(k => details[k] !== card[k]);
  const file = req.images.photo;
  if (!changed.length && !file) return res.json({ card: cardView(card) });
  const reconfirm = category.restricted && (!card.category_id || (card.authorization_status !== 'pending' && (file || changed.some(k => CONFIRMED_FIELDS.includes(k)))));
  const photo = file ? await storePhoto(card.id, file) : null;
  const { data, error } = await supabase.from('company_id_cards').update({
    ...details, ...(photo ? { photo_path: photo, photo_mime: file.mimetype } : {}), ...(reconfirm ? { authorization_status: 'pending', authorized_by: null, authorized_at: null } : {}),
    updated_by: req.session.user.username, updated_at: nowIso()
  }).eq('id', card.id).neq('status', 'revoked').select(CARD_COLS);
  if (error || !data.length) { if (photo) await dropPrivate(photo); throw (error && error.code === '23505' ? fail(409, TAKEN) : error) || fail(409, 'This card was revoked while you were editing it.'); }
  if (photo && card.photo_path) await dropPrivate(card.photo_path);
  if (card.department_id && card.department_id !== data[0].department_id) must(await supabase.from('departments').update({ head_card_id: null }).eq('id', card.department_id).eq('head_card_id', card.id));
  const named = changed.filter(k => !k.endsWith('_id')).map(k => `${k.replace(/_/g, ' ')}: "${card[k] ?? ''}" to "${details[k] ?? ''}"`);
  await audit(req.session.user, 'card_updated', { cardId: card.id, details: [...named, details.category_id && `category: ${category.name}`, photo && 'photograph replaced', reconfirm && 'position needs confirmation again'].filter(Boolean).join('; ') });
  return res.json({ card: cardView(data[0]) });
}));

const TRANSITIONS = {
  suspended: { from: ['active'], action: 'card_suspended' },
  active: { from: ['suspended'], action: 'card_reactivated' },
  revoked: { from: ['active', 'suspended'], action: 'card_revoked' }
};
router.post('/cards/:id/status', handle(async (req, res) => {
  const status = String((req.body || {}).status);
  const move = Object.hasOwn(TRANSITIONS, status) ? TRANSITIONS[status] : null;
  if (!move) throw fail(400, 'Unknown status.');
  const reason = sanitizeString((req.body || {}).reason, 300);
  if (status !== 'active' && reason.length < 3) throw fail(400, 'Give a reason. It is kept in the audit log.');
  const card = await getCard(req.params.id);
  if (card.status === 'revoked') throw fail(409, 'This card was permanently revoked and cannot be changed.');
  // Any administrator may suspend a lost executive card at once; undoing it needs executive authority
  if (status !== 'suspended') await guardExecutive(req, card, `${status === 'active' ? 'reactivate' : 'revoke'} an executive's card`);
  // The current status is part of the update, so two administrators cannot overwrite each other
  const data = must(await supabase.from('company_id_cards').update({ status, status_reason: reason || null, status_changed_at: nowIso(), updated_by: req.session.user.username, updated_at: nowIso() }).eq('id', card.id).in('status', move.from).select(CARD_COLS));
  if (!data.length) throw fail(409, `This card is already ${card.status}.`);
  if (status === 'revoked') must(await supabase.from('departments').update({ head_card_id: null }).eq('head_card_id', card.id));
  await audit(req.session.user, move.action, { cardId: card.id, details: reason || null });
  res.json({ card: cardView(data[0]) });
}));

// Confirming that a person really holds an executive position. Never automatic.
router.post('/cards/:id/authorization', handle(async (req, res) => {
  const confirm = (req.body || {}).decision === 'confirm';
  if (!confirm && (req.body || {}).decision !== 'withdraw') throw fail(400, 'Choose confirm or withdraw.');
  const card = await getCard(req.params.id);
  await needAuthority(req.session.user, 'confirm or withdraw an executive position');
  if (card.authorization_status === 'not_applicable') throw fail(409, 'This ID category has no executive position to confirm.');
  if (card.status === 'revoked') throw fail(409, 'This card was permanently revoked and cannot be changed.');
  const reason = sanitizeString((req.body || {}).reason, 300);
  if (!confirm && reason.length < 3) throw fail(400, 'Give a reason. It is kept in the audit log.');
  if (confirm && (req.body || {}).seen_at !== card.updated_at) throw fail(409, 'This card was changed since you opened it. Check it again before confirming.');
  const data = must(await supabase.from('company_id_cards').update({
    authorization_status: confirm ? 'confirmed' : 'withdrawn', authorized_by: confirm ? req.session.user.username : null, authorized_at: confirm ? nowIso() : null, updated_by: req.session.user.username, updated_at: nowIso()
  }).eq('id', card.id).eq('updated_at', card.updated_at).in('authorization_status', confirm ? ['pending', 'withdrawn'] : ['pending', 'confirmed']).select(CARD_COLS));
  if (!data.length) throw fail(409, 'This position was already decided or the card was changed. Reload it and check again.');
  if (!confirm) must(await supabase.from('departments').update({ head_card_id: null }).eq('head_card_id', card.id));
  await audit(req.session.user, confirm ? 'position_confirmed' : 'position_withdrawn', { cardId: card.id, details: confirm ? `${card.job_title}${card.classification ? ` (${card.classification})` : ''}` : reason });
  res.json({ card: cardView(data[0]) });
}));

// A new QR code for the same person: the old code stops working at once
router.post('/cards/:id/reissue', handle(async (req, res) => {
  const token = newToken();
  await guardExecutive(req, await getCard(req.params.id), 'replace the QR code of an executive');
  const data = must(await supabase.from('company_id_cards').update({ token_hash: hashToken(token), token_encrypted: encryptToken(token), token_issued_at: nowIso(), updated_by: req.session.user.username, updated_at: nowIso() }).eq('id', req.params.id).neq('status', 'revoked').select(CARD_COLS));
  if (!data.length) throw fail(409, 'A revoked card cannot be given a new QR code.');
  await audit(req.session.user, 'qr_reissued', { cardId: req.params.id });
  res.json({ card: cardView(data[0]) });
}));

router.get('/cards/:id/photo', handle(async (req, res) => {
  const card = await getCard(req.params.id, ', photo_mime');
  if (!card.photo_path) throw fail(404, 'No photograph.');
  await sendPrivate(res, card.photo_path, card.photo_mime);
}));

/** Refuses to hand out a card that is not valid, or an executive card nobody has confirmed. */
function needPrintable(card) {
  const status = effectiveStatus(card);
  if (!['active', 'upcoming'].includes(status)) throw fail(409, `This card is ${status}, so its QR code and ID card cannot be downloaded.`);
  if (!isAuthorized(card)) throw fail(409, 'The executive position has not been confirmed, so this card cannot be downloaded yet.');
}

// ?preview=1 shows the code in the dashboard; without it, the file is downloaded and logged
router.get('/cards/:id/qr.:format(png|svg)', handle(async (req, res) => {
  const card = await getCard(req.params.id, ', token_encrypted');
  const preview = req.query.preview === '1';
  if (!preview) needPrintable(card);
  const token = decryptToken(card.token_encrypted);
  if (!token) throw fail(409, 'This QR code cannot be drawn again because the server\'s IDENTITY_TOKEN_SECRET has changed. Issue a new QR code for this card.');
  const options = { errorCorrectionLevel: 'M', margin: 4, color: { dark: '#000000', light: '#ffffff' } };
  const svg = req.params.format === 'svg';
  const file = svg ? await QRCode.toString(verifyUrl(token), { ...options, type: 'svg' }) : await QRCode.toBuffer(verifyUrl(token), { ...options, width: 1024 });
  if (!preview) {
    res.set('Content-Disposition', `attachment; filename="${card.staff_id}-qr.${req.params.format}"`);
    await audit(req.session.user, 'qr_downloaded', { cardId: card.id, details: req.params.format.toUpperCase() });
  }
  res.type(svg ? 'image/svg+xml' : 'image/png').send(file);
}));

// The card itself is drawn in the browser; this checks that it may be printed and records it
const FORMATS = { pdf: 'Print-ready PDF', bleed: 'PDF with bleed and crop marks', front: 'Front PNG', back: 'Back PNG', both: 'Both sides PNG', print: 'Printed' };
router.post('/cards/:id/print', handle(async (req, res) => {
  const b = req.body || {};
  const card = await getCard(req.params.id);
  needPrintable(card);
  const design = sanitizeString(b.design, 120);
  await audit(req.session.user, b.format === 'print' ? 'card_printed' : 'card_downloaded', { cardId: card.id, details: `${Object.hasOwn(FORMATS, String(b.format)) ? FORMATS[b.format] : 'PDF'}${design ? `, design: ${design}` : ''}` });
  res.json({ ok: true });
}));

// ---------- Verification requests ----------
const resultsFor = async (ids) => new Map((ids.length ? must(await supabase.from('verification_results').select(RESULT_COLS).in('request_id', ids)) : []).map(r => [r.request_id, r]));

router.get('/requests', handle(async (req, res) => {
  const { page, limit, from, to } = paging(req.query);
  let q = supabase.from('verification_requests').select(`${REQUEST_COLS}, card:company_id_cards(full_name, staff_id)`, { count: 'exact' });
  if (REQUEST_STATUSES.includes(req.query.status)) q = q.eq('status', req.query.status);
  const term = searchTerm(req.query.q);
  if (term) q = q.or(`reference.ilike.%${term}%,requester_name.ilike.%${term}%,requester_email.ilike.%${term}%,submitted_staff_id.ilike.%${term}%`);
  const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
  if (error) throw error;
  const results = await resultsFor(data.map(r => r.id));
  res.json({ requests: data.map(r => ({ ...r, result: results.get(r.id) || null })), total: count || 0, page, limit });
}));

async function getRequest(id) {
  const r = must(await supabase.from('verification_requests').select(REQUEST_COLS).eq('id', id).maybeSingle());
  if (!r) throw fail(404, 'Verification request not found.');
  return r;
}

router.get('/requests/:id', handle(async (req, res) => {
  const request = await getRequest(req.params.id);
  const [results, notes, log, card] = await Promise.all([
    resultsFor([request.id]),
    supabase.from('verification_notes').select('id, note, admin_username, created_at').eq('request_id', request.id).order('created_at', { ascending: true }),
    supabase.from('verification_audit_logs').select('id, action, actor, details, created_at').eq('request_id', request.id).order('created_at', { ascending: false }).limit(50),
    request.card_id ? getCard(request.card_id) : null
  ]);
  res.json({ request, result: results.get(request.id) || null, notes: must(notes), log: must(log), card: card && cardView(card), reasons: REASONS, rejections: Object.fromEntries(Object.entries(REJECTIONS).map(([k, v]) => [k, v.label])) });
}));

router.post('/requests/:id/review', handle(async (req, res) => {
  const data = must(await supabase.from('verification_requests').update({ status: 'under_review', reviewed_by: req.session.user.username, updated_at: nowIso() }).eq('id', req.params.id).eq('status', 'pending').select('id, card_id'));
  if (!data.length) { await getRequest(req.params.id); throw fail(409, 'This request is no longer pending.'); }
  await audit(req.session.user, 'review_started', { requestId: req.params.id, cardId: data[0].card_id });
  res.json({ ok: true });
}));

router.post('/requests/:id/decision', handle(async (req, res) => {
  const b = req.body || {};
  const approve = b.decision === 'approve';
  if (!approve && b.decision !== 'reject') throw fail(400, 'Choose approve or reject.');
  const request = await getRequest(req.params.id);
  if (!['pending', 'under_review'].includes(request.status)) throw fail(409, 'This request has already been decided.');
  const result = { request_id: request.id, decided_by: req.session.user.username, decided_at: nowIso(), token_hash: hashToken(newToken()), token_expires_at: nowIso() };
  const card = request.card_id ? await getCard(request.card_id) : null;
  if (approve) {
    const status = card ? effectiveStatus(card) : 'unknown';
    if (status !== 'active') {
      await audit(req.session.user, 'approval_blocked', { requestId: request.id, cardId: request.card_id, details: `Card status: ${status}` });
      throw fail(409, card ? `This identity card is ${status === 'upcoming' ? 'not valid until its issue date' : status}, so the request cannot be approved.` : 'This request does not match any identity record, so it cannot be approved.');
    }
    if (!isAuthorized(card)) {
      await audit(req.session.user, 'approval_blocked', { requestId: request.id, cardId: request.card_id, details: 'Executive position not confirmed' });
      throw fail(409, 'The executive position on this card has not been confirmed, so the request cannot be approved.');
    }
    if (b.confirm_match !== true) throw fail(400, 'Confirm that the identity matches company records.');
    Object.assign(result, { outcome: 'verified', verified_name: card.full_name, verified_position: card.job_title, verified_staff_id: card.staff_id });
  } else {
    if (!Object.hasOwn(REJECTIONS, String(b.reason))) throw fail(400, 'Choose a reason for the rejection.');
    Object.assign(result, { outcome: 'not_verified', rejection_reason: b.reason });
  }
  // One result per request is enforced by the database, which also re-checks the card at this instant
  const { data: saved, error } = await supabase.from('verification_results').insert(result).select('id').single();
  if (error) {
    if (error.code === '23505') throw fail(409, 'This request has already been decided.');
    if (error.code === '23514') throw fail(409, 'This identity card is no longer valid, so the request cannot be approved.');
    throw error;
  }
  const { data: moved, error: moveError } = await supabase.from('verification_requests').update({ status: approve ? 'approved' : 'rejected', reviewed_by: req.session.user.username, updated_at: nowIso() }).eq('id', request.id).in('status', ['pending', 'under_review']).select('id');
  if (moveError || !moved.length) {
    await supabase.from('verification_results').delete().eq('id', saved.id);
    throw moveError || fail(409, 'This request has already been decided.');
  }
  await audit(req.session.user, approve ? 'request_approved' : 'request_rejected', { requestId: request.id, cardId: request.card_id, details: approve ? 'Confirmed as matching company records' : REJECTIONS[b.reason].label });
  const email = await identityMail.sendResult(request.id).catch(err => { errorLog.record('identity-email', err.message); return null; });
  await audit('system', email && email.email_status === 'sent' ? 'result_email_sent' : 'result_email_failed', { requestId: request.id, cardId: request.card_id });
  res.json({ ok: true, emailed: !!email && email.email_status === 'sent', emailError: email ? email.email_error : 'The email could not be sent.' });
}));

router.post('/requests/:id/complete', handle(async (req, res) => {
  const data = must(await supabase.from('verification_requests').update({ status: 'completed', completed_at: nowIso(), updated_at: nowIso() }).eq('id', req.params.id).in('status', ['approved', 'rejected']).select('id, card_id'));
  if (!data.length) { await getRequest(req.params.id); throw fail(409, 'Only an approved or rejected request can be marked as completed.'); }
  await audit(req.session.user, 'request_completed', { requestId: req.params.id, cardId: data[0].card_id });
  res.json({ ok: true });
}));

router.post('/requests/:id/notes', handle(async (req, res) => {
  const note = sanitizeString((req.body || {}).note, 3000);
  if (!note) throw fail(400, 'Write a note first.');
  const request = await getRequest(req.params.id);
  must(await supabase.from('verification_notes').insert({ request_id: request.id, note, admin_username: req.session.user.username }));
  await audit(req.session.user, 'note_added', { requestId: request.id, cardId: request.card_id });
  res.status(201).json({ ok: true });
}));

// Sends the result (or the confirmation, before a decision) again
router.post('/requests/:id/email', handle(async (req, res) => {
  const request = await getRequest(req.params.id);
  const decided = !['pending', 'under_review'].includes(request.status);
  const out = decided ? await identityMail.sendResult(request.id) : await identityMail.sendConfirmation(request.id);
  const ok = !!out && (out.email_status || out.confirmation_status) === 'sent';
  await audit(req.session.user, `${decided ? 'result' : 'confirmation'}_email_${ok ? 'sent' : 'failed'}`, { requestId: request.id, cardId: request.card_id });
  if (!ok) throw fail(502, `The email was not sent. ${(out && (out.email_error || out.confirmation_error)) || ''}`.trim());
  res.json({ ok: true });
}));

// ---------- Audit log ----------
router.get('/audit', handle(async (req, res) => {
  const { page, limit, from, to } = paging(req.query);
  const { data, error, count } = await supabase.from('verification_audit_logs')
    .select('id, action, actor, details, created_at, card:company_id_cards(staff_id, full_name), request:verification_requests(reference)', { count: 'exact' })
    .order('created_at', { ascending: false }).range(from, to);
  if (error) throw error;
  res.json({ log: data, total: count || 0, page, limit });
}));

module.exports = router;
