// server/identityShared.js
// Values and rules shared by the public verification pages, the admin module and the emails.
const crypto = require('crypto');
const supabase = require('./database');
const { mailEnv } = require('./mail/config');
const errorLog = require('./errorLog');

const REASONS = {
  employment: 'Employment verification',
  business: 'Business transaction',
  partnership: 'Partnership or collaboration',
  professional: 'Professional identification',
  security: 'Security purposes',
  general: 'General identity confirmation',
  other: 'Other'
};
const REQUEST_STATUSES = ['pending', 'under_review', 'approved', 'rejected', 'completed'];
const CARD_STATUSES = ['active', 'upcoming', 'expired', 'suspended', 'revoked'];
// The administrator picks one of these; only this wording ever reaches the requester,
// so internal remarks cannot be sent out by accident.
const REJECTIONS = {
  no_match: { label: 'No matching company record', text: 'The details submitted could not be matched to our company identity records.' },
  not_valid: { label: 'Card is not currently valid', text: 'The identification submitted could not be confirmed as currently valid.' },
  insufficient: { label: 'Not enough information', text: 'The request did not include enough information for us to complete the verification.' },
  declined: { label: 'Request declined', text: 'We were unable to approve this verification request.' }
};
const MIGRATION = { error: 'ID cards need the latest database update. Run 2026-12-25-identity-verification.sql and then 2026-12-26-corporate-id-management.sql from database/migrations.', code: 'MIGRATION_REQUIRED' };
const RESULT_LINK_DAYS = 30;

// Dates on a card are calendar dates in Nigeria, whatever the server's own time zone
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** The one place that decides whether a card is valid now. */
function effectiveStatus(card) {
  if (card.status !== 'active') return card.status;
  const day = today();
  if (card.expiry_date < day) return 'expired';
  if (card.issue_date > day) return 'upcoming';
  return 'active';
}
/** An executive card counts only once an authorized administrator has confirmed the position. */
const isAuthorized = (card) => !['pending', 'withdrawn'].includes(card.authorization_status);

// ---------- Tokens ----------
const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const newToken = () => crypto.randomBytes(24).toString('base64url'); // 192 random bits
const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

// QR tokens are stored hashed for lookups, plus an encrypted copy so the same QR code
// can be drawn again. The key never leaves the server's environment.
function tokenKey() {
  const secret = process.env.IDENTITY_TOKEN_SECRET || process.env.SESSION_SECRET;
  return secret ? crypto.createHmac('sha256', secret).update('identity-qr-tokens').digest() : null;
}
function encryptToken(token) {
  const key = tokenKey();
  if (!key) throw Object.assign(new Error('Set IDENTITY_TOKEN_SECRET on the server before issuing identity cards.'), { status: 503 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(b => b.toString('base64url')).join('.');
}
/** Returns the token, or null if it was encrypted with a different secret. */
function decryptToken(stored) {
  try {
    const [iv, tag, body] = String(stored).split('.').map(p => Buffer.from(p, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', tokenKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch { return null; }
}

const verifyUrl = (token) => `${mailEnv().baseUrl}/verify/${token}`;
const resultUrl = (token) => `${mailEnv().baseUrl}/verify/result/${token}`;

// ---------- Human-readable numbers (never used as security tokens) ----------
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L
const randomCode = (n) => Array.from({ length: n }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
const newReference = () => `VR-${today().replace(/-/g, '')}-${randomCode(6)}`;
const STAFF_ID_RE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const normalizeStaffId = (v) => String(v || '').trim().toUpperCase().replace(/[\s–—]+/g, '-').slice(0, 40);

// ---------- Audit log ----------
/** `actor` is a session user or a plain label such as "visitor". Never pass tokens or contact details in `details`. */
async function audit(actor, action, { cardId = null, requestId = null, details = null } = {}) {
  const { error } = await supabase.from('verification_audit_logs').insert({
    card_id: cardId, request_id: requestId, action,
    actor: String(actor && typeof actor === 'object' ? actor.username : actor || 'system').slice(0, 100),
    details: details ? String(details).slice(0, 500) : null
  }).then(r => r, err => ({ error: err }));
  if (error) {
    console.error('[identity] audit entry not saved:', action, error.message);
    errorLog.record('identity', `Audit entry "${action}" not saved: ${error.message}`);
  }
}

module.exports = {
  REASONS, REQUEST_STATUSES, CARD_STATUSES, REJECTIONS, MIGRATION, RESULT_LINK_DAYS, today, effectiveStatus, isAuthorized,
  TOKEN_RE, newToken, hashToken, encryptToken, decryptToken, verifyUrl, resultUrl,
  newReference, STAFF_ID_RE, normalizeStaffId, audit
};
