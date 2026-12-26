// server/identityMail.js
// Emails to people who ask us to verify an identity, sent through the site's existing
// Resend setup. They never name the person being verified or give details about them:
// the outcome is on the secure result page.
const supabase = require('./database');
const { getSettings, fromHeader, replyToHeader, mailEnv } = require('./mail/config');
const { getResend, classifyError } = require('./mail/resendClient');
const { buildMessage, esc } = require('./mail/render');
const { REJECTIONS, RESULT_LINK_DAYS, newToken, hashToken, resultUrl } = require('./identityShared');
const errorLog = require('./errorLog');

const MAX_ATTEMPTS = 4;
const RETRY_AFTER_MS = 5 * 60 * 1000;
const nowIso = () => new Date().toISOString();
const longDate = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });
const isReal = (v) => typeof v === 'string' && !!v.trim() && !/^PLACEHOLDER_|^\[.*\]$/.test(v.trim());

async function contactLine(settings) {
  const { data } = await supabase.from('company_settings').select('email, phone').eq('id', 1).maybeSingle();
  const c = data || {};
  const env = mailEnv();
  const email = settings.contact_email || settings.reply_to || env.replyTo || (isReal(c.email) ? c.email.replace(/^mailto:/i, '').trim() : '');
  const phone = settings.contact_phone || (isReal(c.phone) ? c.phone.replace(/^tel:/i, '').trim() : '');
  const bits = [];
  if (email) bits.push(`email <a href="mailto:${esc(email)}">${esc(email)}</a>`);
  if (phone) bits.push(`call ${esc(phone)}`);
  bits.push(`visit <a href="${esc(env.baseUrl)}/contact">${esc(env.baseUrl.replace(/^https?:\/\//, ''))}/contact</a>`);
  return bits.join(', or ');
}

/** Sends one message. Resolves to { ok } or { ok: false, error, permanent }. */
async function send({ to, subject, preheader, bodyHtml, reference, kind, idempotencyKey }) {
  const settings = await getSettings();
  const resend = getResend();
  const from = fromHeader(settings);
  if (!resend || !from) return { ok: false, error: 'Email sending is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL).' };
  const { data: blocked } = await supabase.from('email_suppressions').select('reason').eq('email', to).in('reason', ['bounced', 'complained']).maybeSingle();
  if (blocked) return { ok: false, permanent: true, error: `Not sent: this address ${blocked.reason === 'bounced' ? 'bounced' : 'reported our email as spam'} before.` };
  const contact = await contactLine(settings);
  const { html, text } = buildMessage({
    subject, preheader, settings, footerNote: `This email is about identity verification request ${reference}.`,
    bodyHtml: `${bodyHtml}<p>If you have any questions, please quote your reference number and ${contact}.</p><p>Kind regards,<br>SHEREBOY TECH LTD Verification Team</p>`
  });
  const replyTo = replyToHeader(settings);
  try {
    const { error } = await resend.emails.send(
      { from, to: [to], subject, html, text, ...(replyTo ? { replyTo } : {}), tags: [{ name: 'kind', value: kind }] },
      { idempotencyKey }
    );
    if (!error) return { ok: true };
    return { ok: false, permanent: ['permanent', 'account'].includes(classifyError(error)), error: String(error.message || error.name).slice(0, 300) };
  } catch (err) { return { ok: false, error: String(err.message).slice(0, 300) }; }
}

const facts = (rows) => `<p>${rows.map(([k, v]) => `<strong>${esc(k)}:</strong> ${esc(v)}`).join('<br>')}</p>`;

async function sendConfirmation(requestId) {
  const { data: r, error } = await supabase.from('verification_requests').select('id, reference, requester_name, requester_email, created_at, confirmation_attempts').eq('id', requestId).maybeSingle();
  if (error) throw error;
  if (!r) return null;
  const out = await send({
    to: r.requester_email, reference: r.reference, kind: 'identity_confirmation', idempotencyKey: `identity-confirmation/${r.id}`,
    subject: `SHEREBOY TECH LTD – Verification Request Received (${r.reference})`, preheader: `Reference ${r.reference}`,
    bodyHtml: `<h1>We received your request</h1><p>Hello ${esc(r.requester_name)},</p>
<p>Your identity verification request has been received successfully. Our verification team will review it and send the result to this email address.</p>
${facts([['Request reference number', r.reference], ['Date received', longDate(r.created_at)]])}
<p>If you did not make this request, you can ignore this email.</p>`
  });
  const update = { confirmation_status: out.ok ? 'sent' : 'failed', confirmation_error: out.ok ? null : out.error, confirmation_attempts: out.permanent ? MAX_ATTEMPTS : r.confirmation_attempts + 1, updated_at: nowIso() };
  await supabase.from('verification_requests').update(update).eq('id', r.id);
  return update;
}

/**
 * Sends the decision. Only the hash of a result link is stored, so each send makes a new
 * link and the previous one stops working.
 */
async function sendResult(requestId) {
  const [{ data: r, error: e1 }, { data: result, error: e2 }] = await Promise.all([
    supabase.from('verification_requests').select('id, reference, requester_name, requester_email').eq('id', requestId).maybeSingle(),
    supabase.from('verification_results').select('*').eq('request_id', requestId).maybeSingle()
  ]);
  if (e1 || e2) throw e1 || e2;
  if (!r || !result) return null;
  const token = newToken();
  const { error: e3 } = await supabase.from('verification_results').update({
    token_hash: hashToken(token), token_expires_at: new Date(Date.now() + RESULT_LINK_DAYS * 86400000).toISOString(), updated_at: nowIso()
  }).eq('id', result.id);
  if (e3) throw e3;

  const verified = result.outcome === 'verified';
  const list = facts([['Request reference number', r.reference], ['Verification date', longDate(result.decided_at)], ['Result', verified ? 'Identity verified' : 'Identity not verified']]);
  const button = `<p><a class="email-btn" href="${esc(resultUrl(token))}">View the result</a></p><p>This private link works for ${RESULT_LINK_DAYS} days. Please do not share it.</p>`;
  const out = await send({
    to: r.requester_email, reference: r.reference, kind: 'identity_result', idempotencyKey: `identity-result/${result.id}/${hashToken(token).slice(0, 16)}`,
    subject: verified ? 'SHEREBOY TECH LTD – Identity Verification Completed' : 'SHEREBOY TECH LTD – Verification Result',
    preheader: `Reference ${r.reference}`,
    bodyHtml: verified
      ? `<h1>Identity verification completed</h1><p>Hello ${esc(r.requester_name)},</p><p>We have completed your verification request. The identity you submitted has been successfully matched against our company identity records.</p>${list}${button}`
      : `<h1>Your verification result</h1><p>Hello ${esc(r.requester_name)},</p><p>Thank you for your verification request. We have reviewed it, and unfortunately we could not confirm the identity you submitted.</p><p>${esc((REJECTIONS[result.rejection_reason] || REJECTIONS.declined).text)}</p>${list}${button}`
  });
  const update = { email_status: out.ok ? 'sent' : 'failed', email_error: out.ok ? null : out.error, email_attempts: out.permanent ? MAX_ATTEMPTS : result.email_attempts + 1, updated_at: nowIso(), ...(out.ok ? { email_sent_at: nowIso() } : {}) };
  await supabase.from('verification_results').update(update).eq('id', result.id);
  return update;
}

/** Retries emails that failed, or whose sending was cut off by a restart. */
let sweeping = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const before = new Date(Date.now() - RETRY_AFTER_MS).toISOString();
    const since = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    const [a, b] = await Promise.all([
      supabase.from('verification_requests').select('id').in('confirmation_status', ['pending', 'failed']).lt('confirmation_attempts', MAX_ATTEMPTS).lt('updated_at', before).gte('created_at', since).limit(20),
      supabase.from('verification_results').select('request_id').in('email_status', ['pending', 'failed']).lt('email_attempts', MAX_ATTEMPTS).lt('updated_at', before).gte('created_at', since).limit(20)
    ]);
    // Before the database update is run these tables don't exist, and there is nothing to retry
    for (const row of a.data || []) await sendConfirmation(row.id).catch(err => errorLog.record('identity-email', err.message));
    for (const row of b.data || []) await sendResult(row.request_id).catch(err => errorLog.record('identity-email', err.message));
  } finally { sweeping = false; }
}
function startSweeper() {
  sweep().catch(() => {});
  const t = setInterval(() => sweep().catch(() => {}), RETRY_AFTER_MS);
  if (t.unref) t.unref();
}

module.exports = { sendConfirmation, sendResult, sweep, startSweeper };
