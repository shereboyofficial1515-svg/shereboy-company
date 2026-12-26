// server/routes/identityAdmin.js
// Identity Verification Management and Verification Requests. Administrators only:
// editors are refused here, not just in the browser. Cards and requests are never
// deleted, and every action is written to verification_audit_logs.
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const router = express.Router();
const supabase = require('../database');
const { requireAuth, requireRole } = require('../auth');
const { sanitizeString } = require('../middleware/security');
const { isMissingTableError } = require('../dbCompat');
const { TYPES, PRIVATE_BUCKET, bucketProblem } = require('../uploadStore');
const { getSettings, fromHeader } = require('../mail/config');
const { getResend } = require('../mail/resendClient');
const identityMail = require('../identityMail');
const errorLog = require('../errorLog');
const {
  REASONS, REQUEST_STATUSES, CARD_STATUSES, REJECTIONS, MIGRATION, today, effectiveStatus, newToken, hashToken,
  encryptToken, decryptToken, verifyUrl, newStaffId, STAFF_ID_RE, normalizeStaffId, audit
} = require('../identityShared');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// Tokens, hashes and storage paths are left out of everything sent to the browser
const CARD_COLS = 'id, staff_id, full_name, job_title, department, issue_date, expiry_date, status, status_reason, status_changed_at, photo_path, token_issued_at, created_by, updated_by, created_at, updated_at';
const REQUEST_COLS = 'id, reference, card_id, lookup_method, submitted_staff_id, requester_name, requester_email, requester_organization, relationship, reason, reason_other, purpose, consent_at, status, suspected_spam, confirmation_status, confirmation_error, reviewed_by, completed_at, created_at';
const RESULT_COLS = 'request_id, outcome, rejection_reason, decided_by, decided_at, token_expires_at, email_status, email_error, email_sent_at';
const nowIso = () => new Date().toISOString();

router.use(requireAuth, requireRole('admin'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json({ error: 'Not found.' })));

const fail = (status, message) => Object.assign(new Error(message), { status });
const must = ({ data, error }) => { if (error) throw error; return data; };
const handle = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) {
    if (isMissingTableError(err)) return res.status(409).json(MIGRATION);
    if (err.status) return res.status(err.status).json({ error: err.message });
    errorLog.record('identity', err.message, { method: req.method, path: req.route && req.route.path });
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
  return undefined;
};
const paging = (q) => { const page = Math.max(parseInt(q.page, 10) || 1, 1); const limit = Math.min(Math.max(parseInt(q.limit, 10) || 20, 1), 100); return { page, limit, from: (page - 1) * limit, to: page * limit - 1 }; };
const searchTerm = (v) => String(v || '').replace(/[%,()*\\"]/g, ' ').trim().slice(0, 80);
const cardView = ({ photo_path: photo, ...c }) => ({ ...c, has_photo: !!photo, effective_status: effectiveStatus(c) });

const receivePhoto = (req, res, next) => multer({
  storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 12, fieldSize: 5000 },
  fileFilter: (r, file, cb) => (PHOTO_TYPES.includes(file.mimetype) ? cb(null, true) : cb(fail(400, 'The passport photograph must be a JPEG, PNG or WEBP image.')))
}).single('photo')(req, res, (err) => {
  if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The passport photograph can be up to 5MB.' : (err.status ? err.message : 'The form could not be read. Please try again.') });
  if (req.file && !TYPES[req.file.mimetype].sig(req.file.buffer)) return res.status(400).json({ error: 'That file is not a genuine JPEG, PNG or WEBP image.' });
  return next();
});

function readDetails(b) {
  const d = {
    full_name: sanitizeString(b.full_name, 100), job_title: sanitizeString(b.job_title, 100), department: sanitizeString(b.department, 100),
    issue_date: String(b.issue_date || ''), expiry_date: String(b.expiry_date || '')
  };
  if (d.full_name.length < 2) throw fail(400, 'Enter the person\'s full name.');
  if (d.job_title.length < 2) throw fail(400, 'Enter the job title or position.');
  if (d.department.length < 2) throw fail(400, 'Enter the department or category.');
  for (const [k, label] of [['issue_date', 'issue date'], ['expiry_date', 'expiry date']]) {
    const t = DATE_RE.test(d[k]) ? new Date(`${d[k]}T00:00:00Z`) : null;
    if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d[k]) throw fail(400, `Enter a valid ${label}.`);
  }
  if (d.expiry_date <= d.issue_date) throw fail(400, 'The expiry date must be after the issue date.');
  return d;
}

async function storePhoto(cardId, file) {
  const problem = await bucketProblem(PRIVATE_BUCKET, false);
  if (problem) throw fail(503, `The photograph could not be stored. ${problem}`);
  const path = `identity/${cardId}/${crypto.randomBytes(8).toString('hex')}.${TYPES[file.mimetype].ext}`;
  const { error } = await supabase.storage.from(PRIVATE_BUCKET).upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
  if (error) throw fail(503, `The photograph could not be stored: ${error.message}`);
  return path;
}
const dropPhoto = (path) => supabase.storage.from(PRIVATE_BUCKET).remove([path]).then(({ error }) => { if (error) errorLog.record('identity', `Old photograph not removed: ${error.message}`); }, () => {});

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
  // A HEAD request carries no error text, so a missing table is detected with a normal one
  must(await supabase.from('company_id_cards').select('id').limit(1));
  const [total, active, expired, suspended, revoked, ...byStatus] = await Promise.all([
    count(cards()), count(cards().eq('status', 'active').lte('issue_date', day).gte('expiry_date', day)),
    count(cards().eq('status', 'active').lt('expiry_date', day)), count(cards().eq('status', 'suspended')), count(cards().eq('status', 'revoked')),
    ...REQUEST_STATUSES.map(s => count(requests(s)))
  ]);
  res.json({
    cards: { total, active, expired, suspended, revoked },
    requests: Object.fromEntries(REQUEST_STATUSES.map((s, i) => [s, byStatus[i]])),
    storageProblem: await bucketProblem(PRIVATE_BUCKET, false).catch(err => err.message),
    emailReady: !!(getResend() && fromHeader(await getSettings()))
  });
}));

// ---------- Identity cards ----------
router.get('/cards', handle(async (req, res) => {
  const { page, limit, from, to } = paging(req.query);
  let q = supabase.from('company_id_cards').select(CARD_COLS, { count: 'exact' });
  const day = today();
  const s = CARD_STATUSES.includes(req.query.status) ? req.query.status : '';
  if (s === 'suspended' || s === 'revoked') q = q.eq('status', s);
  else if (s) {
    q = q.eq('status', 'active');
    if (s === 'expired') q = q.lt('expiry_date', day);
    if (s === 'upcoming') q = q.gt('issue_date', day);
    if (s === 'active') q = q.lte('issue_date', day).gte('expiry_date', day);
  }
  const term = searchTerm(req.query.q);
  if (term) q = q.or(`full_name.ilike.%${term}%,staff_id.ilike.%${term}%`);
  const { data, error, count } = await q.order('created_at', { ascending: false }).range(from, to);
  if (error) throw error;
  res.json({ cards: data.map(cardView), total: count || 0, page, limit });
}));

router.post('/cards', receivePhoto, handle(async (req, res) => {
  const b = req.body || {};
  const details = readDetails(b);
  if (!req.file) throw fail(400, 'Upload a passport photograph.');
  const chosen = normalizeStaffId(b.staff_id);
  if (chosen && (!STAFF_ID_RE.test(chosen) || chosen.length < 4)) throw fail(400, 'A staff ID uses letters, numbers and dashes, for example STL-2026-A7K2MP. Leave it empty to generate one.');
  const id = crypto.randomUUID();
  const token = newToken();
  const encrypted = encryptToken(token);
  const photo = await storePhoto(id, req.file);
  let card;
  try {
    for (let attempt = 0; !card; attempt += 1) {
      const { data, error } = await supabase.from('company_id_cards').insert({
        id, staff_id: chosen || newStaffId(), ...details, status: 'active', photo_path: photo, photo_mime: req.file.mimetype,
        token_hash: hashToken(token), token_encrypted: encrypted, created_by: req.session.user.username
      }).select(CARD_COLS).single();
      if (!error) card = data;
      else if (error.code !== '23505') throw error;
      else if (chosen) throw fail(409, `The staff ID ${chosen} is already in use.`);
      else if (attempt >= 3) throw error;
    }
  } catch (err) { await dropPhoto(photo); throw err; }
  await audit(req.session.user, 'card_created', { cardId: id, details: `${card.staff_id}, valid ${card.issue_date} to ${card.expiry_date}` });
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

router.put('/cards/:id', receivePhoto, handle(async (req, res) => {
  const card = await getCard(req.params.id);
  if (card.status === 'revoked') throw fail(409, 'A revoked card cannot be edited. Register the person again to issue a new one.');
  const details = readDetails(req.body || {});
  const changed = Object.keys(details).filter(k => details[k] !== card[k]);
  if (!changed.length && !req.file) return res.json({ card: cardView(card) });
  const photo = req.file ? await storePhoto(card.id, req.file) : null;
  const { data, error } = await supabase.from('company_id_cards').update({
    ...details, ...(photo ? { photo_path: photo, photo_mime: req.file.mimetype } : {}), updated_by: req.session.user.username, updated_at: nowIso()
  }).eq('id', card.id).neq('status', 'revoked').select(CARD_COLS);
  if (error || !data.length) { if (photo) await dropPhoto(photo); throw error || fail(409, 'This card was revoked while you were editing it.'); }
  if (photo && card.photo_path) await dropPhoto(card.photo_path);
  await audit(req.session.user, 'card_updated', { cardId: card.id, details: [...changed.map(k => `${k.replace(/_/g, ' ')}: "${card[k]}" to "${details[k]}"`), ...(photo ? ['photograph replaced'] : [])].join('; ') });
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
  // The current status is part of the update, so two administrators cannot overwrite each other
  const data = must(await supabase.from('company_id_cards').update({ status, status_reason: reason || null, status_changed_at: nowIso(), updated_by: req.session.user.username, updated_at: nowIso() }).eq('id', card.id).in('status', move.from).select(CARD_COLS));
  if (!data.length) throw fail(409, `This card is already ${card.status}.`);
  await audit(req.session.user, move.action, { cardId: card.id, details: reason || null });
  res.json({ card: cardView(data[0]) });
}));

// A new QR code for the same person: the old code stops working at once
router.post('/cards/:id/reissue', handle(async (req, res) => {
  const token = newToken();
  await getCard(req.params.id);
  const data = must(await supabase.from('company_id_cards').update({ token_hash: hashToken(token), token_encrypted: encryptToken(token), token_issued_at: nowIso(), updated_by: req.session.user.username, updated_at: nowIso() }).eq('id', req.params.id).neq('status', 'revoked').select(CARD_COLS));
  if (!data.length) throw fail(409, 'A revoked card cannot be given a new QR code.');
  await audit(req.session.user, 'qr_reissued', { cardId: req.params.id });
  res.json({ card: cardView(data[0]) });
}));

router.get('/cards/:id/photo', handle(async (req, res) => {
  const card = await getCard(req.params.id, ', photo_mime');
  if (!card.photo_path) throw fail(404, 'No photograph.');
  const { data, error } = await supabase.storage.from(PRIVATE_BUCKET).download(card.photo_path);
  if (error) throw fail(502, 'The photograph could not be loaded from storage.');
  res.type(card.photo_mime).send(Buffer.from(await data.arrayBuffer()));
}));

const PRINTABLE = ['active', 'upcoming'];
const notPrintable = (status) => fail(409, `This card is ${status}, so its QR code and ID card cannot be downloaded.`);

// ?preview=1 shows the code in the dashboard; without it, the file is downloaded and logged
router.get('/cards/:id/qr.:format(png|svg)', handle(async (req, res) => {
  const card = await getCard(req.params.id, ', token_encrypted');
  const preview = req.query.preview === '1';
  if (!preview && !PRINTABLE.includes(effectiveStatus(card))) throw notPrintable(effectiveStatus(card));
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
router.post('/cards/:id/print', handle(async (req, res) => {
  const card = await getCard(req.params.id);
  if (!PRINTABLE.includes(effectiveStatus(card))) throw notPrintable(effectiveStatus(card));
  await audit(req.session.user, 'card_downloaded', { cardId: card.id, details: (req.body || {}).format === 'png' ? 'PNG' : 'PDF' });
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
