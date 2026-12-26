// public/js/verify.js
// The identity verification form (/verify and the address in every QR code) and the
// private result page. Loaded only on those pages.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lastPart = location.pathname.split('/').filter(Boolean).pop() || '';

  async function call(path, body) {
    let res;
    try {
      res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    } catch { throw new Error('You appear to be offline. Please check your connection and try again.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { fields: data.errors, code: data.code, status: res.status });
    return data;
  }

  // ---------- Bot check: find the number the server hid (see server/botCheck.js) ----------
  const K = new Uint32Array(64); const H0 = new Uint32Array(8);
  (function constants() {
    let n = 0;
    for (let p = 2; n < 64; p += 1) {
      let prime = true;
      for (let d = 2; d * d <= p; d += 1) if (p % d === 0) { prime = false; break; }
      if (!prime) continue;
      const frac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
      if (n < 8) H0[n] = frac(Math.sqrt(p));
      K[n] = frac(Math.cbrt(p));
      n += 1;
    }
  })();
  const W = new Uint32Array(64);
  /** SHA-256 of a short ASCII text (up to 55 characters: one block). */
  function sha256(text) {
    W.fill(0);
    for (let i = 0; i < text.length; i += 1) W[i >> 2] |= text.charCodeAt(i) << (24 - (i % 4) * 8);
    W[text.length >> 2] |= 0x80 << (24 - (text.length % 4) * 8);
    W[15] = text.length * 8;
    for (let i = 16; i < 64; i += 1) {
      const a = W[i - 15]; const b = W[i - 2];
      W[i] = W[i - 16] + W[i - 7] + ((a >>> 7 | a << 25) ^ (a >>> 18 | a << 14) ^ a >>> 3) + ((b >>> 17 | b << 15) ^ (b >>> 19 | b << 13) ^ b >>> 10);
    }
    let [a, b, c, d, e, f, g, h] = H0;
    for (let i = 0; i < 64; i += 1) {
      const t1 = h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + ((e & f) ^ (~e & g)) + K[i] + W[i] | 0;
      const t2 = ((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + ((a & b) ^ (a & c) ^ (b & c)) | 0;
      h = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0;
    }
    return [a, b, c, d, e, f, g, h].map((v, i) => ((v + H0[i]) >>> 0).toString(16).padStart(8, '0')).join('');
  }
  async function solve() {
    const c = await call('/api/identity/challenge');
    for (let n = 0; n < c.max; n += 1) {
      if (sha256(`${c.salt}.${n}`) === c.challenge) return { salt: c.salt, challenge: c.challenge, signature: c.signature, number: n };
      if (n % 4000 === 3999) await new Promise(r => setTimeout(r)); // keep typing smooth
    }
    throw new Error('The security check could not be completed. Please try again.');
  }
  let check = null;
  // Solved while the person fills in the form, and again if it is close to expiring
  function botCheck() {
    if (!check || Date.now() - check.at > 15 * 60 * 1000) {
      const current = { at: Date.now(), solution: solve() };
      current.solution.catch(() => { if (check === current) check = null; });
      check = current;
    }
    return check.solution;
  }

  // ---------- Request form ----------
  const form = $('verifyForm');
  if (form) {
    const scanned = !$('vfStaffId');
    const status = $('verifyStatus');
    const submit = $('verifySubmit');
    const label = submit.textContent;
    const val = (id) => $(id).value.trim();
    const setError = (id, msg) => {
      $(`${id}Error`).textContent = msg || '';
      const input = $(id);
      if (!input) return;
      const hint = $(`${id}Hint`);
      input.setAttribute('aria-describedby', [hint && hint.id, msg && `${id}Error`].filter(Boolean).join(' '));
      if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    };
    const FIELD_IDS = { staff_id: 'vfStaffId', name: 'vfName', email: 'vfEmail', relationship: 'vfRelationship', reason: 'vfReason', reason_other: 'vfReasonOther', purpose: 'vfPurpose', consent: 'vfConsent' };
    const showErrors = (errors) => {
      Object.entries(FIELD_IDS).forEach(([key, id]) => setError(id, errors[key]));
      const first = Object.keys(FIELD_IDS).find(k => errors[k] && $(FIELD_IDS[k]));
      if (first) $(FIELD_IDS[first]).focus();
    };
    const busy = (on) => {
      submit.disabled = on;
      submit.setAttribute('aria-busy', String(on));
      submit.innerHTML = on ? '<span class="spinner" aria-hidden="true"></span> Submitting…' : esc(label);
    };

    form.addEventListener('focusin', () => { botCheck().catch(() => {}); }, { once: true });
    $('vfReason').addEventListener('change', () => {
      const other = $('vfReason').value === 'other';
      $('vfReasonOtherField').hidden = !other;
      $('vfReasonOther').required = other;
      if (!other) setError('vfReasonOther', '');
    });
    form.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid')) setError(e.target.id, ''); });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      status.hidden = true;
      const errors = {};
      if (!scanned && !val('vfStaffId')) errors.staff_id = 'Enter the identification number shown on the card.';
      if (val('vfName').length < 2) errors.name = 'Enter your full name.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val('vfEmail'))) errors.email = val('vfEmail') ? 'Enter a valid email address, for example name@example.com.' : 'Enter your email address.';
      if (val('vfRelationship').length < 2) errors.relationship = 'Tell us your relationship with this person.';
      if (!val('vfReason')) errors.reason = 'Choose a reason for the verification.';
      if (val('vfReason') === 'other' && val('vfReasonOther').length < 3) errors.reason_other = 'Please explain the reason.';
      if (val('vfPurpose').length < 10) errors.purpose = 'Please describe the purpose in at least 10 characters.';
      if (!$('vfConsent').checked) errors.consent = 'Please confirm that we may use this information to process your request.';
      showErrors(errors);
      if (Object.keys(errors).length) return;

      busy(true);
      const body = {
        ...(scanned ? { token: lastPart } : { staff_id: val('vfStaffId') }),
        name: val('vfName'), email: val('vfEmail'), organization: val('vfOrganization'), relationship: val('vfRelationship'),
        reason: val('vfReason'), reason_other: val('vfReasonOther'), purpose: val('vfPurpose'), consent: true, website: form.elements.website.value
      };
      try {
        const send = async () => call('/api/identity/requests', { ...body, bot_check: await botCheck() });
        const data = await send().catch((err) => {
          if (err.code !== 'BOT_CHECK') throw err;
          check = null; // expired: solve a new one, once
          return send();
        });
        $('verifyDoneText').textContent = data.message;
        $('verifyRefWrap').hidden = !data.reference;
        $('verifyReference').textContent = data.reference || '';
        form.hidden = true;
        $('verifyDone').hidden = false;
        $('verifyDone').focus();
        $('verifyDone').scrollIntoView({ block: 'center' });
      } catch (err) {
        check = null;
        if (err.fields) showErrors(err.fields);
        status.textContent = err.message;
        status.className = 'fb-status fb-status--error';
        status.hidden = false;
      } finally { busy(false); }
    });
  }

  // ---------- Private result page ----------
  const box = $('verifyResult');
  if (box) {
    const icon = (n) => `<svg class="icon" aria-hidden="true"><use href="#i-${n}"/></svg>`;
    const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });
    const card = (kind, ic, title, rows, text, extra = '') => `<article class="verify-card verify-card--${kind}">
        <header class="verify-card__brand"><img src="/assets/images/shereboy-tech-mark-transparent.webp" alt="" width="90" height="32"><span>SHEREBOY TECH LTD</span></header>
        <div class="verify-card__status"><span class="verify-badge">${icon(ic)}</span><p>${title}</p></div>
        ${text ? `<p class="verify-card__text">${esc(text)}</p>` : ''}
        ${rows.length ? `<dl class="verify-card__facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
        ${extra}
      </article>`;
    const load = async () => {
      box.setAttribute('aria-busy', 'true');
      try {
        const r = await call('/api/identity/result', { token: lastPart });
        box.innerHTML = r.status === 'verified'
          ? card('ok', 'check', 'IDENTITY VERIFIED', [['Name', r.name], ['Position', r.position], ['Staff identification number', r.staffId], ['Verification date', day(r.date)], ['Request reference', r.reference]], 'This person has been matched against the company identity records of SHEREBOY TECH LTD.')
          : card('no', 'close', 'IDENTITY NOT VERIFIED', [['Request reference', r.reference], ['Verification date', day(r.date)]], r.explanation, '<a class="btn btn--ghost" href="/contact">Contact us</a>');
      } catch (err) {
        const gone = err.status === 404;
        box.innerHTML = card('none', 'warning', gone ? 'Result not available' : 'Could not load the result', [], err.message, gone ? '<a class="btn btn--ghost" href="/contact">Contact us</a>' : '<button type="button" class="btn btn--ghost" id="resultRetry">Try again</button>');
        const retry = $('resultRetry');
        if (retry) retry.addEventListener('click', load);
      }
      box.setAttribute('aria-busy', 'false');
    };
    load();
  }
})();
