// server/routes/identity.js
// Public identity verification: ask for a verification, and read the result with the
// private link from the email. Submitting never says whether a card or number exists.
const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const supabase = require('../database');
const { rateLimit, sanitizeString } = require('../middleware/security');
const { isMissingTableError, queryWithFallback } = require('../dbCompat');
const { normalizeEmail } = require('../mail/subscribers');
const { clientIp } = require('../clientIp');
const { createChallenge, verifySolution } = require('../botCheck');
const { notifyNewVerificationRequest } = require('../email');
const errorLog = require('../errorLog');
const identityMail = require('../identityMail');
const { REASONS, REJECTIONS, TOKEN_RE, hashToken, normalizeStaffId, STAFF_ID_RE, newReference, effectiveStatus, isAuthorized, audit } = require('../identityShared');

const EMAIL_DAILY_LIMIT = 5;
const NOT_OPEN = { error: 'Identity verification is not open yet. Please check back soon.' };
const RECEIVED = 'Your verification request has been received successfully. Our verification team will review your request and send the result to your email address.';
const keyed = (v) => crypto.createHmac('sha256', process.env.SESSION_SECRET || 'identity').update(String(v)).digest('hex').slice(0, 40);

const limiter = (minutes, max, error) => rateLimit({ windowMs: minutes * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, message: { error } });
const challengeLimiter = limiter(15, 40, 'Too many attempts. Please wait a few minutes and try again.');
const submitLimiter = limiter(60, 10, 'You have sent several verification requests recently. Please try again later.');
const resultLimiter = limiter(15, 30, 'Too many attempts. Please wait a few minutes and try again.');

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// GET /api/identity/challenge — the bot check a browser solves before submitting
router.get('/challenge', challengeLimiter, (req, res) => res.json(createChallenge()));

// POST /api/identity/requests
router.post('/requests', submitLimiter, async (req, res) => {
  const b = req.body || {};
  const byQr = b.token !== undefined && b.token !== '';
  const token = byQr && TOKEN_RE.test(String(b.token)) ? String(b.token) : '';
  const staffId = byQr ? '' : normalizeStaffId(b.staff_id);
  const name = sanitizeString(b.name, 100);
  const email = normalizeEmail(b.email || '');
  const organization = sanitizeString(b.organization, 150);
  const relationship = sanitizeString(b.relationship, 150);
  const reason = Object.hasOwn(REASONS, String(b.reason)) ? String(b.reason) : '';
  const reasonOther = reason === 'other' ? sanitizeString(b.reason_other, 300) : '';
  const purpose = sanitizeString(b.purpose, 1500);

  const errors = {};
  if (byQr && !token) errors.staff_id = 'This QR code link is not complete. Please scan the code again.';
  if (!byQr && !STAFF_ID_RE.test(staffId)) errors.staff_id = staffId ? 'Enter the identification number exactly as it appears on the card.' : 'Enter the identification number shown on the card.';
  if (name.length < 2) errors.name = 'Enter your full name.';
  if (!email) errors.email = b.email ? 'Enter a valid email address, for example name@example.com.' : 'Enter your email address.';
  if (relationship.length < 2) errors.relationship = 'Tell us your relationship with this person.';
  if (!reason) errors.reason = 'Choose a reason for the verification.';
  if (reason === 'other' && reasonOther.length < 3) errors.reason_other = 'Please explain the reason.';
  if (purpose.length < 10) errors.purpose = 'Please describe the purpose in at least 10 characters.';
  if (b.consent !== true) errors.consent = 'Please confirm that we may use this information to process your request.';
  if (Object.keys(errors).length) return res.status(400).json({ error: Object.values(errors)[0], errors });

  if (!verifySolution(b.bot_check)) return res.status(400).json({ error: 'The security check has expired. Please press submit again.', code: 'BOT_CHECK' });
  // Browser autofill can fill the hidden field for real people, so it only flags the request
  const trapped = String(b.website || '').trim() !== '';

  try {
    const lookup = supabase.from('company_id_cards').select('id');
    const { data: card, error: cardError } = await (byQr ? lookup.eq('token_hash', hashToken(token)) : lookup.eq('staff_id', staffId)).maybeSingle();
    if (cardError) { if (isMissingTableError(cardError)) return res.status(503).json(NOT_OPEN); throw cardError; }

    const submitterHash = keyed(clientIp(req));
    const duplicateHash = keyed(`${email}|${card ? card.id : (byQr ? hashToken(token) : staffId)}`);
    const findOpen = async () => {
      const { data, error } = await supabase.from('verification_requests').select('reference, submitter_hash').eq('duplicate_hash', duplicateHash).in('status', ['pending', 'under_review']).limit(1);
      if (error) throw error;
      return data[0];
    };
    // The reference is only repeated to whoever sent the first request
    const duplicate = (open) => res.status(200).json({ success: true, duplicate: true, message: 'You already have an open request for this identity. We will email you the result when the review is finished.', ...(open.submitter_hash === submitterHash ? { reference: open.reference } : {}) });
    const open = await findOpen();
    if (open) return duplicate(open);

    // Stops the form being used to fill someone else's inbox
    const { count, error: countError } = await supabase.from('verification_requests').select('id', { count: 'exact', head: true }).eq('requester_email', email).gte('created_at', new Date(Date.now() - 86400000).toISOString());
    if (countError) throw countError;
    if (count >= EMAIL_DAILY_LIMIT) return res.status(429).json({ error: 'Several requests were already made with this email address today. Please try again tomorrow.' });

    const id = crypto.randomUUID();
    let reference;
    for (let attempt = 0; ; attempt += 1) {
      reference = newReference();
      const { error } = await supabase.from('verification_requests').insert({
        id, reference, card_id: card ? card.id : null, lookup_method: byQr ? 'qr' : 'manual', submitted_staff_id: staffId || null,
        requester_name: name, requester_email: email, requester_organization: organization || null, relationship, reason, reason_other: reasonOther || null, purpose,
        consent_at: new Date().toISOString(), status: 'pending', suspected_spam: trapped, submitter_hash: submitterHash, duplicate_hash: duplicateHash,
        confirmation_status: trapped ? 'not_sent' : 'pending'
      });
      if (!error) break;
      if (error.code !== '23505') throw error;
      const winner = await findOpen(); // a double click: the first one stands
      if (winner) return duplicate(winner);
      if (attempt >= 2) throw error;
    }
    await audit('visitor', 'request_submitted', { cardId: card ? card.id : null, requestId: id, details: `${reference} by ${byQr ? 'QR code' : 'identification number'}${card ? '' : ' (no matching card)'}` });
    res.status(201).json({ success: true, reference, message: RECEIVED });
    if (!trapped) {
      identityMail.sendConfirmation(id).catch(err => errorLog.record('identity-email', err.message));
      notifyNewVerificationRequest({ reference, reason: REASONS[reason] }).catch(() => {});
    }
    return undefined;
  } catch (err) {
    errorLog.record('identity', err.message);
    console.error('[identity] request failed:', err.message);
    return res.status(500).json({ error: 'We could not save your request just now. Please try again.' });
  }
});

// POST /api/identity/result — the token travels in the body, so it stays out of access logs
router.post('/result', resultLimiter, async (req, res) => {
  const token = String((req.body || {}).token || '');
  const missing = () => res.status(404).json({ error: 'This result link is not valid or has expired. Please use the link in our most recent email to you, or contact us with your reference number.' });
  if (!TOKEN_RE.test(token)) return missing();
  try {
    const { data: r, error } = await supabase.from('verification_results').select('request_id, outcome, rejection_reason, verified_name, verified_position, verified_staff_id, decided_at, token_expires_at').eq('token_hash', hashToken(token)).maybeSingle();
    if (error) { if (isMissingTableError(error)) return missing(); throw error; }
    if (!r || Date.parse(r.token_expires_at) < Date.now()) return missing();
    const { data: request, error: e2 } = await supabase.from('verification_requests').select('reference, card_id').eq('id', r.request_id).single();
    if (e2) throw e2;
    const base = { reference: request.reference, date: r.decided_at };
    let body;
    if (r.outcome === 'verified') {
      // A link must not keep vouching for a card that was suspended, revoked or has expired since
      const { data: card, error: e3 } = await queryWithFallback(full => supabase.from('company_id_cards').select(`status, issue_date, expiry_date${full ? ', authorization_status' : ''}`).eq('id', request.card_id).maybeSingle());
      if (e3) throw e3;
      body = card && effectiveStatus(card) === 'active' && isAuthorized(card)
        ? { ...base, status: 'verified', name: r.verified_name, position: r.verified_position, staffId: r.verified_staff_id }
        : { ...base, status: 'not_verified', explanation: 'This result is no longer current. The identification can no longer be confirmed as valid. Please submit a new request if you still need a verification.' };
    } else {
      body = { ...base, status: 'not_verified', explanation: (REJECTIONS[r.rejection_reason] || REJECTIONS.declined).text };
    }
    await audit('requester', 'result_viewed', { cardId: request.card_id, requestId: r.request_id, details: `${request.reference}: ${body.status === 'verified' ? 'identity verified' : 'identity not verified'}` });
    return res.json(body);
  } catch (err) {
    errorLog.record('identity', err.message);
    return res.status(500).json({ error: 'We could not load this result just now. Please try again.' });
  }
});

module.exports = router;
