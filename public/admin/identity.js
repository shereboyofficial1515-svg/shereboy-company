// public/admin/identity.js
// Identity Verification Management and Verification Requests. The server decides who may
// do what and whether a card is valid; this file only shows it and draws the ID card.
(function () {
  'use strict';
  const { api, json, esc, toast, confirmDialog, timeAgo, openDialog, closeDialog, isAdmin } = window.AdminKit;
  // A card date is a calendar day, not a moment: it must read (and print) the same in every time zone
  const fmtDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : window.AdminKit.fmtDate(d));
  const byId = (id) => document.getElementById(id);
  const cardsRoot = byId('identityCenter');
  const requestsRoot = byId('verificationCenter');
  const modal = byId('emailModal');
  const modalBody = byId('emailModalBody');
  const modalTitle = byId('emailModalTitle');
  const BASE = '/api/identity-admin';

  const CARD = { active: ['green', 'Active'], upcoming: ['blue', 'Not valid yet'], expired: ['amber', 'Expired'], suspended: ['amber', 'Suspended'], revoked: ['red', 'Revoked'] };
  const REQUEST = { pending: ['blue', 'Pending'], under_review: ['amber', 'Under Review'], approved: ['green', 'Approved'], rejected: ['red', 'Rejected'], completed: ['grey', 'Completed'] };
  const EMAIL = { pending: ['amber', 'Sending'], sent: ['green', 'Sent'], failed: ['red', 'Failed'], not_sent: ['grey', 'Not sent (possible spam)'] };
  const REASONS = { employment: 'Employment verification', business: 'Business transaction', partnership: 'Partnership or collaboration', professional: 'Professional identification', security: 'Security purposes', general: 'General identity confirmation', other: 'Other' };
  const ACTIONS = {
    card_created: 'Card registered', card_updated: 'Card details edited', card_suspended: 'Card suspended', card_reactivated: 'Card reactivated', card_revoked: 'Card permanently revoked',
    qr_reissued: 'New QR code issued', qr_downloaded: 'QR code downloaded', card_downloaded: 'ID card downloaded', request_submitted: 'Request submitted', review_started: 'Review started',
    request_approved: 'Request approved', request_rejected: 'Request rejected', request_completed: 'Request completed', approval_blocked: 'Approval blocked', note_added: 'Internal note added',
    result_email_sent: 'Result email sent', result_email_failed: 'Result email failed', confirmation_email_sent: 'Confirmation email sent', confirmation_email_failed: 'Confirmation email failed', result_viewed: 'Result page viewed'
  };
  const pill = (map, key) => `<span class="pill pill--${(map[key] || ['grey'])[0]}">${esc((map[key] || [0, key])[1])}</span>`;
  const outcome = (r) => (r ? pill({ verified: ['green', 'Verified'], not_verified: ['red', 'Not verified'] }, r.outcome) : '');
  const when = (d) => new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const skeleton = '<div class="card"><span class="skeleton"></span><br><span class="skeleton"></span><br><span class="skeleton"></span></div>';
  const stat = (label, value, hint) => `<div class="em-stat"><span class="em-stat__label">${esc(label)}</span><strong>${value}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const btn = (act, label, cls = 'ghost', extra = '') => `<button type="button" class="btn btn--${cls} btn--sm" data-id-act="${act}" ${extra}>${esc(label)}</button>`;
  const state = { tab: 'cards', cards: { page: 1 }, requests: { page: 1, status: '' }, audit: { page: 1 }, current: null, loadId: 0 };

  function busy(b, on, text = 'Working…') {
    if (!b) return;
    if (on) { b.dataset.label = b.textContent; b.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(text)}`; b.disabled = true; } else if (b.dataset.label) { b.textContent = b.dataset.label; b.disabled = false; }
  }
  function showError(root, err) {
    root.innerHTML = err.code === 'MIGRATION_REQUIRED'
      ? '<div class="card em-notice"><h2>One step left: update the database</h2><p>Back up your database, then run <code>2026-12-25-identity-verification.sql</code> in the Supabase SQL Editor.</p></div>'
      : `<div class="card em-notice"><p>${esc(err.message)}</p><button type="button" class="btn btn--ghost" data-id-reload>Try again</button></div>`;
  }
  const query = (f) => { const p = new URLSearchParams(); Object.entries(f).forEach(([k, v]) => { if (v) p.set(k, v); }); return p.toString(); };
  const pager = (d, key) => {
    const pages = Math.ceil(d.total / d.limit);
    return pages > 1 ? `<span>Page ${d.page} of ${pages} · ${d.total} items</span><div><button type="button" class="btn btn--ghost btn--sm" data-id-page="-1" data-list="${key}" ${d.page <= 1 ? 'disabled' : ''}>Previous</button><button type="button" class="btn btn--ghost btn--sm" data-id-page="1" data-list="${key}" ${d.page >= pages ? 'disabled' : ''}>Next</button></div>` : `<span>${d.total} item${d.total === 1 ? '' : 's'}</span>`;
  };
  const logList = (log) => (log.length ? `<ul class="idv-log">${log.map(l => `<li><strong>${esc(ACTIONS[l.action] || l.action)}</strong><span>${esc(l.actor)} · ${when(l.created_at)}</span>${l.details ? `<p>${esc(l.details)}</p>` : ''}</li>`).join('')}</ul>` : '<p class="em-muted">Nothing recorded yet.</p>');
  function openModal(title, html) { modalTitle.textContent = title; modalBody.innerHTML = html; if (modal.hidden) openDialog(modal); }
  function wireFilters(map, filters, reload) {
    let t;
    Object.entries(map).forEach(([id, key]) => {
      const el = byId(id);
      el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { clearTimeout(t); t = setTimeout(() => { filters[key] = el.value.trim(); filters.page = 1; reload(); }, el.type === 'search' ? 300 : 0); });
    });
  }

  function setBadge(requests) {
    const n = requests.pending;
    const b = byId('verificationBadge');
    b.textContent = n; b.hidden = !n;
  }
  const warnings = (o) => [
    o.storageProblem && `<div class="card em-notice idv-warn"><strong>Photographs cannot be stored yet</strong><p>${esc(o.storageProblem)}</p></div>`,
    !o.emailReady && '<div class="card em-notice idv-warn"><strong>Emails cannot be sent yet</strong><p>Set RESEND_API_KEY and RESEND_FROM_EMAIL on the server. Until then, requesters receive no confirmation or result.</p></div>'
  ].filter(Boolean).join('');

  // ---------- Identity cards ----------
  async function loadCards() {
    cardsRoot.innerHTML = skeleton;
    try {
      const o = await api(`${BASE}/overview`);
      setBadge(o.requests);
      cardsRoot.innerHTML = `${warnings(o)}
        <div class="em-stats">${stat('Registered', o.cards.total)}${stat('Active', o.cards.active)}${stat('Expired', o.cards.expired)}${stat('Suspended', o.cards.suspended)}${stat('Revoked', o.cards.revoked)}</div>
        <div class="card fb-filters idv-filters">
          <input class="fb-search" type="search" id="idvQ" placeholder="Search name or ID number" value="${esc(state.cards.q || '')}" aria-label="Search identity records">
          <select id="idvStatus" aria-label="Status">${opt('', 'All statuses', state.cards.status)}${Object.entries(CARD).map(([k, v]) => opt(k, v[1], state.cards.status)).join('')}</select>
        </div>
        <div class="table-card"><table class="table"><thead><tr><th>Name</th><th>ID number</th><th>Position</th><th>Department</th><th>Expires</th><th>Status</th></tr></thead><tbody id="idvRows"><tr><td colspan="6"><span class="skeleton"></span></td></tr></tbody></table><div class="pager" id="idvPager"></div></div>`;
      wireFilters({ idvQ: 'q', idvStatus: 'status' }, state.cards, fillCards);
      await fillCards();
    } catch (err) { showError(cardsRoot, err); }
  }
  async function fillCards() {
    const mine = state.loadId += 1;
    try {
      const d = await api(`${BASE}/cards?${query(state.cards)}`);
      if (mine !== state.loadId || !byId('idvRows')) return; // a newer search is already running
      const filtered = state.cards.q || state.cards.status;
      byId('idvRows').innerHTML = d.cards.length ? d.cards.map(c => `<tr class="em-row" data-id-card="${esc(c.id)}" tabindex="0">
        <td data-label="Name"><strong>${esc(c.full_name)}</strong></td><td data-label="ID number"><code>${esc(c.staff_id)}</code></td><td data-label="Position">${esc(c.job_title)}</td>
        <td data-label="Department">${esc(c.department)}</td><td data-label="Expires">${fmtDate(c.expiry_date)}</td><td data-label="Status">${pill(CARD, c.effective_status)}</td></tr>`).join('')
        : `<tr><td colspan="6" class="table-empty">${filtered ? 'No identity record matches your search.' : 'No one is registered yet. Press Register person to create the first ID card.'}</td></tr>`;
      byId('idvPager').innerHTML = pager(d, 'cards');
    } catch (err) { showError(cardsRoot, err); }
  }

  async function loadAudit() {
    cardsRoot.innerHTML = skeleton;
    try {
      const d = await api(`${BASE}/audit?${query({ ...state.audit, limit: 30 })}`);
      cardsRoot.innerHTML = `<div class="table-card"><table class="table"><thead><tr><th>When</th><th>Action</th><th>By</th><th>Concerning</th><th>Details</th></tr></thead><tbody>${d.log.length ? d.log.map(l => `<tr>
        <td data-label="When">${when(l.created_at)}</td><td data-label="Action"><strong>${esc(ACTIONS[l.action] || l.action)}</strong></td><td data-label="By">${esc(l.actor)}</td>
        <td data-label="Concerning">${[l.card && `${esc(l.card.full_name)} <code>${esc(l.card.staff_id)}</code>`, l.request && `<code>${esc(l.request.reference)}</code>`].filter(Boolean).join('<br>') || '—'}</td>
        <td data-label="Details" class="idv-wrap">${esc(l.details || '—')}</td></tr>`).join('') : '<tr><td colspan="5" class="table-empty">Every registration, change and decision will be listed here.</td></tr>'}</tbody></table><div class="pager">${pager(d, 'audit')}</div></div>`;
    } catch (err) { showError(cardsRoot, err); }
  }

  function setTab(tab) {
    state.tab = tab === 'audit' ? 'audit' : 'cards';
    document.querySelectorAll('[data-id-tab]').forEach(b => { const on = b.dataset.idTab === state.tab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
    return state.tab === 'audit' ? loadAudit() : loadCards();
  }

  // ---------- Register and edit ----------
  function cardForm(card) {
    const c = card || {};
    const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const now = new Date();
    const f = (name, label, value, attrs = '', hint = '') => `<div class="field"><label for="idf_${name}">${label}</label><input id="idf_${name}" name="${name}" value="${esc(value || '')}" ${attrs}>${hint ? `<p class="field__hint">${hint}</p>` : ''}</div>`;
    openModal(card ? `Edit ${c.full_name}` : 'Register a person', `<form class="form" id="idCardForm" novalidate>
      <div class="field"><label for="idf_photo">Passport photograph ${card ? '' : '<span class="req" aria-hidden="true">*</span>'}</label>
        <div class="idv-photo"><span class="idv-photo__frame" id="idPhotoPreview">${c.has_photo ? `<img src="${BASE}/cards/${c.id}/photo?v=${encodeURIComponent(c.updated_at)}" alt="Current photograph">` : ''}</span>
        <div><input type="file" id="idf_photo" name="photo" accept="image/jpeg,image/png,image/webp"><p class="field__hint">JPEG, PNG or WEBP, up to 5MB. A plain background works best. It is stored privately and printed only on the card.</p></div></div></div>
      ${f('full_name', 'Full name <span class="req" aria-hidden="true">*</span>', c.full_name, 'maxlength="100" required')}
      <div class="form-row">${f('job_title', 'Job title or position <span class="req" aria-hidden="true">*</span>', c.job_title, 'maxlength="100" required')}${f('department', 'Department or category <span class="req" aria-hidden="true">*</span>', c.department, 'maxlength="100" required')}</div>
      ${card ? `<p class="em-muted">Staff ID <code>${esc(c.staff_id)}</code> stays the same. Print the card again if the changes appear on it.</p>` : f('staff_id', 'Staff identification number', '', 'maxlength="40" placeholder="Generated automatically" autocomplete="off"', 'Leave empty to generate a unique number.')}
      <div class="form-row">${f('issue_date', 'Issue date <span class="req" aria-hidden="true">*</span>', c.issue_date || iso(now), 'type="date" required')}${f('expiry_date', 'Expiry date <span class="req" aria-hidden="true">*</span>', c.expiry_date || iso(new Date(now.getFullYear() + 2, now.getMonth(), now.getDate())), 'type="date" required')}</div>
      <p class="form-error" id="idFormError" role="alert" hidden></p>
      <div class="em-actions"><button type="submit" class="btn btn--primary">${card ? 'Save changes' : 'Register and create ID card'}</button>${card ? btn('back', 'Cancel') : ''}</div></form>`);
    const form = byId('idCardForm');
    let shown = '';
    form.elements.photo.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (shown) URL.revokeObjectURL(shown);
      shown = file ? URL.createObjectURL(file) : '';
      byId('idPhotoPreview').innerHTML = shown ? `<img src="${shown}" alt="Chosen photograph">` : '';
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const error = byId('idFormError');
      const bad = [['full_name', 'Enter the full name.'], ['job_title', 'Enter the job title or position.'], ['department', 'Enter the department or category.'], ['issue_date', 'Choose the issue date.'], ['expiry_date', 'Choose the expiry date.']].find(([n]) => !form.elements[n].value.trim());
      const photo = form.elements.photo.files[0];
      const msg = !card && !photo ? 'Choose a passport photograph.' : bad ? bad[1] : form.elements.expiry_date.value <= form.elements.issue_date.value ? 'The expiry date must be after the issue date.' : photo && photo.size > 5 * 1048576 ? 'The photograph can be up to 5MB.' : '';
      error.textContent = msg; error.hidden = !msg;
      if (msg) { if (bad) form.elements[bad[0]].focus(); return; }
      const body = new FormData(form);
      if (!photo) body.delete('photo');
      const save = form.querySelector('[type=submit]');
      busy(save, true, 'Saving…');
      try {
        const { card: saved } = await api(`${BASE}/cards${card ? `/${c.id}` : ''}`, { method: card ? 'PUT' : 'POST', body });
        toast(card ? 'Changes saved.' : `${saved.full_name} is registered as ${saved.staff_id}.`, 'success');
        if (state.tab === 'cards') loadCards();
        openCard(saved.id);
      } catch (err) { error.textContent = err.message; error.hidden = false; busy(save, false); }
    });
  }

  // ---------- Drawing the ID card (CR80, 85.6 x 53.98 mm, at 600 dpi) ----------
  const CW = 2022; const CH = 1276; const SKY = '#0ea5e9'; const INK = '#05080d';
  const loadImage = (src) => new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('An image on the card could not be loaded. Please try again.')); i.src = src; });
  const isReal = (v) => typeof v === 'string' && !!v.trim() && !/^PLACEHOLDER_|^\[.*\]$/.test(v.trim());
  let company = null;

  function fitText(ctx, text, x, y, width, { size, min, weight = 600, font = 'Space Grotesk', lines = 1, color = INK, gap = 1.12 }) {
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    for (let s = size; ; s -= 4) {
      ctx.font = `${weight} ${s}px "${font}", Arial, sans-serif`;
      const out = [];
      String(text).split(/\s+/).forEach((word) => { const last = out[out.length - 1]; if (last !== undefined && ctx.measureText(`${last} ${word}`).width <= width) out[out.length - 1] = `${last} ${word}`; else out.push(word); });
      const fits = out.length <= lines && out.every(l => ctx.measureText(l).width <= width);
      if (fits || s <= min) {
        const used = out.slice(0, lines);
        used.forEach((l, i) => ctx.fillText(l, x, y + s * 0.8 + i * s * gap, width));
        return y + s * gap * used.length;
      }
    }
  }
  function brandBar(ctx, logo, height, label) {
    ctx.fillStyle = INK; ctx.fillRect(0, 0, CW, height);
    ctx.fillStyle = SKY; ctx.fillRect(0, height, CW, 14);
    const h = height * 0.42; const w = h * (logo.naturalWidth / logo.naturalHeight);
    ctx.drawImage(logo, 90, (height - h) / 2, w, h);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.font = '700 84px "Space Grotesk", Arial, sans-serif';
    ctx.fillText('SHEREBOY TECH LTD', 90 + w + 48, height / 2 + 4);
    ctx.fillStyle = '#7dd3fc'; ctx.textAlign = 'right'; ctx.font = '600 44px Inter, Arial, sans-serif';
    ctx.fillText(label, CW - 90, height / 2 + 4);
    ctx.textBaseline = 'alphabetic';
  }

  async function drawCard(card) {
    const version = encodeURIComponent(card.updated_at);
    if (!company) company = await fetch('/api/company').then(r => r.json()).then(d => d.company || {}).catch(() => ({}));
    const [logo, qr, photo] = await Promise.all([
      loadImage('/assets/images/shereboy-tech-mark-transparent.webp'), loadImage(`${BASE}/cards/${card.id}/qr.png?preview=1&v=${version}`),
      card.has_photo ? loadImage(`${BASE}/cards/${card.id}/photo?v=${version}`) : null,
      ...['700 80px "Space Grotesk"', '600 44px Inter', '500 44px "JetBrains Mono"'].map(f => document.fonts.load(f).catch(() => {}))
    ]);
    const make = () => { const c = document.createElement('canvas'); c.width = CW; c.height = CH; const ctx = c.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, CW, CH); return [c, ctx]; };

    const [front, f] = make();
    brandBar(f, logo, 230, 'STAFF ID');
    const px = 90; const py = 320; const pw = 630; const ph = 810; // 35 x 45 mm passport proportions
    f.fillStyle = '#e5e7eb'; f.fillRect(px, py, pw, ph);
    if (photo) {
      const scale = Math.max(pw / photo.naturalWidth, ph / photo.naturalHeight);
      const sw = pw / scale; const sh = ph / scale;
      f.drawImage(photo, (photo.naturalWidth - sw) / 2, (photo.naturalHeight - sh) * 0.3, sw, sh, px, py, pw, ph);
    }
    f.strokeStyle = SKY; f.lineWidth = 10; f.strokeRect(px, py, pw, ph);
    const tx = 810; const tw = CW - tx - 90;
    let y = fitText(f, card.full_name, tx, 325, tw, { size: 124, min: 60, weight: 700, lines: 2 });
    y = fitText(f, card.job_title, tx, y + 14, tw, { size: 66, min: 36, weight: 600, font: 'Inter', lines: 2, color: '#0369a1' });
    const row = (label, value, x, top, width, mono) => {
      f.fillStyle = '#4b5563'; f.textAlign = 'left'; f.font = '600 34px Inter, Arial, sans-serif'; f.fillText(label, x, top);
      fitText(f, value, x, top + 18, width, { size: 58, min: 30, weight: mono ? 500 : 600, font: mono ? 'JetBrains Mono' : 'Inter' });
    };
    const top = Math.max(y + 70, 730);
    const step = Math.min(150, (1120 - top) / 2);
    row('STAFF ID', card.staff_id, tx, top, tw, true);
    row('DEPARTMENT', card.department, tx, top + step, tw);
    row('ISSUED', fmtDate(card.issue_date), tx, top + step * 2, tw / 2 - 20);
    row('EXPIRES', fmtDate(card.expiry_date), tx + tw / 2, top + step * 2, tw / 2 - 20);
    f.fillStyle = SKY; f.fillRect(0, CH - 34, CW, 34);

    const [back, b] = make();
    brandBar(b, logo, 230, 'VERIFICATION');
    const q = 830;
    b.imageSmoothingEnabled = false;
    b.drawImage(qr, 60, 285, q, q);
    b.imageSmoothingEnabled = true;
    const bx = 950; const bw = CW - bx - 90;
    let by = fitText(b, 'Scan to verify this card', bx, 340, bw, { size: 92, min: 60, weight: 700, lines: 2 });
    by = fitText(b, 'Point a phone camera at the code to request verification from our team, or enter the staff ID at shereboytechltd.site/verify', bx, by + 26, bw, { size: 50, min: 34, weight: 500, font: 'Inter', lines: 5, color: '#374151', gap: 1.35 });
    const contact = [isReal(company.address) && company.address.trim(), isReal(company.phone) && company.phone.replace(/^tel:/i, '').trim()].filter(Boolean).join(' · ');
    fitText(b, `This card is the property of SHEREBOY TECH LTD. If found, please return it${contact ? ` to: ${contact}` : ' to the company.'}`, bx, Math.max(by + 50, 850), bw, { size: 40, min: 28, weight: 500, font: 'Inter', lines: 6, color: '#4b5563', gap: 1.35 });
    b.fillStyle = INK; b.fillRect(0, CH - 110, CW, 110);
    b.fillStyle = '#ffffff'; b.textAlign = 'center'; b.font = '500 48px "JetBrains Mono", monospace'; b.fillText(card.staff_id, CW / 2, CH - 38);
    return { front, back };
  }

  const toBlob = (canvas, type, quality) => new Promise(r => canvas.toBlob(r, type, quality));
  /** A two-page PDF at the exact card size, so it prints at 100% on card printers and paper. */
  async function cardPdf(sides) {
    const enc = new TextEncoder(); const parts = []; const offsets = []; let size = 0;
    const put = (d) => { const u = typeof d === 'string' ? enc.encode(d) : d; parts.push(u); size += u.length; };
    const obj = (n, ...body) => { offsets[n] = size; put(`${n} 0 obj\n`); body.forEach(put); put('\nendobj\n'); };
    const pw = (85.6 / 25.4 * 72).toFixed(2); const ph = (53.98 / 25.4 * 72).toFixed(2);
    put('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
    obj(2, `<< /Type /Pages /Count ${sides.length} /Kids [${sides.map((s, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
    for (let i = 0; i < sides.length; i += 1) {
      const n = 3 + i * 3;
      const jpg = new Uint8Array(await (await toBlob(sides[i], 'image/jpeg', 0.95)).arrayBuffer());
      const draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im Do Q`;
      obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`);
      obj(n + 1, `<< /Type /XObject /Subtype /Image /Width ${CW} /Height ${CH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream');
      obj(n + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    }
    const start = size;
    put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // ---------- One card ----------
  async function openCard(id) {
    openModal('Identity record', skeleton);
    try {
      const d = await api(`${BASE}/cards/${id}`);
      const c = d.card;
      state.current = { card: c };
      const s = c.effective_status;
      const printable = s === 'active' || s === 'upcoming';
      openModal(c.full_name, `
        <div class="idv-head">${pill(CARD, s)} <code>${esc(c.staff_id)}</code>${c.status_reason && c.status !== 'active' ? `<span class="em-muted">Reason: ${esc(c.status_reason)}</span>` : ''}</div>
        <div class="idv-sides" id="idvSides" aria-busy="true"><span class="skeleton idv-side"></span><span class="skeleton idv-side"></span></div>
        ${printable ? `<div class="em-actions">${btn('pdf', 'Download ID card (PDF)', 'primary', 'disabled')}${btn('png', 'ID card images (PNG)', 'ghost', 'disabled')}<a class="btn btn--ghost btn--sm" href="${BASE}/cards/${c.id}/qr.png" download>QR code (PNG)</a><a class="btn btn--ghost btn--sm" href="${BASE}/cards/${c.id}/qr.svg" download>QR code (SVG)</a></div>
        <p class="em-muted">Print the PDF at 100% (“Actual size”) on standard 85.6 × 54 mm card stock: page 1 is the front, page 2 the back.</p>` : `<p class="em-muted">Downloads are off because this card is ${esc(CARD[s][1].toLowerCase())}.</p>`}
        <dl class="sys-kv idv-kv"><dt>Position</dt><dd>${esc(c.job_title)}</dd><dt>Department</dt><dd>${esc(c.department)}</dd><dt>Valid</dt><dd>${fmtDate(c.issue_date)} to ${fmtDate(c.expiry_date)}</dd><dt>Registered</dt><dd>${when(c.created_at)} by ${esc(c.created_by)}</dd><dt>QR code issued</dt><dd>${when(c.token_issued_at)}</dd></dl>
        ${c.status === 'revoked' ? '<p class="em-muted">This card is permanently revoked. Register the person again if they need a new one.</p>' : `<div class="em-actions">${btn('edit', 'Edit details')}${btn('reissue', 'Issue a new QR code')}${c.status === 'suspended' ? btn('reactivate', 'Reactivate') : btn('ask-suspended', 'Suspend')}${btn('ask-revoked', 'Revoke permanently', 'danger')}</div>
        <div id="idvAsk"></div>`}
        <h3 class="em-subhead">Verification requests</h3>${d.requests.length ? `<ul class="idv-log">${d.requests.map(r => `<li><button type="button" class="idv-link" data-id-request="${esc(r.id)}">${esc(r.reference)}</button> ${pill(REQUEST, r.status)}<span>${when(r.created_at)}</span></li>`).join('')}</ul>` : '<p class="em-muted">No one has asked to verify this person.</p>'}
        <h3 class="em-subhead">History</h3>${logList(d.log)}`);
      const sides = await drawCard(c).catch((err) => err);
      const box = byId('idvSides');
      if (!box || state.current.card !== c) return;
      box.setAttribute('aria-busy', 'false');
      if (sides instanceof Error) { box.innerHTML = `<p class="form-error">${esc(sides.message)}</p>`; return; }
      state.current.sides = sides;
      box.innerHTML = '';
      [['front', 'Front of the ID card'], ['back', 'Back of the ID card, with the QR code']].forEach(([k, label]) => { sides[k].className = 'idv-side'; sides[k].setAttribute('role', 'img'); sides[k].setAttribute('aria-label', label); box.appendChild(sides[k]); });
      modalBody.querySelectorAll('[data-id-act="pdf"], [data-id-act="png"]').forEach(b => { b.disabled = false; });
    } catch (err) { showError(modalBody, err); }
  }

  const askReason = (status) => {
    const revoke = status === 'revoked';
    byId('idvAsk').innerHTML = `<div class="idv-ask"><div class="field"><label for="idvReason">Reason for ${revoke ? 'revoking' : 'suspending'} this card</label><input id="idvReason" maxlength="300" placeholder="${revoke ? 'e.g. Left the company' : 'e.g. Card reported lost'}"><p class="field__hint">Kept in the audit log. Requesters never see it.</p></div>
      <div class="em-actions">${btn('set-status', revoke ? 'Revoke permanently' : 'Suspend card', 'danger', `data-status="${status}"`)}${btn('ask-cancel', 'Cancel')}</div></div>`;
    byId('idvReason').focus();
  };

  // ---------- Requests ----------
  async function loadRequests() {
    requestsRoot.innerHTML = skeleton;
    try {
      const o = await api(`${BASE}/overview`);
      setBadge(o.requests);
      requestsRoot.innerHTML = `${o.emailReady ? '' : warnings({ emailReady: false })}
        <div class="em-stats">${Object.entries(REQUEST).map(([k, v]) => stat(v[1], o.requests[k])).join('')}</div>
        <div class="card fb-filters idv-filters">
          <input class="fb-search" type="search" id="vrQ" placeholder="Search reference, requester, email or ID number" value="${esc(state.requests.q || '')}" aria-label="Search verification requests">
          <select id="vrStatus" aria-label="Status">${opt('', 'All statuses', state.requests.status)}${Object.entries(REQUEST).map(([k, v]) => opt(k, v[1], state.requests.status)).join('')}</select>
        </div>
        <div class="table-card"><table class="table"><thead><tr><th>Reference</th><th>Requester</th><th>Person being verified</th><th>Reason</th><th>Submitted</th><th>Status</th></tr></thead><tbody id="vrRows"><tr><td colspan="6"><span class="skeleton"></span></td></tr></tbody></table><div class="pager" id="vrPager"></div></div>`;
      wireFilters({ vrQ: 'q', vrStatus: 'status' }, state.requests, fillRequests);
      await fillRequests();
    } catch (err) { showError(requestsRoot, err); }
  }
  const person = (r) => (r.card ? `<div>${esc(r.card.full_name)}<br><code>${esc(r.card.staff_id)}</code></div>` : `<div><span class="pill pill--red">No matching record</span><br><code>${esc(r.submitted_staff_id || 'Unknown QR code')}</code></div>`);
  async function fillRequests() {
    const mine = state.loadId += 1;
    try {
      const d = await api(`${BASE}/requests?${query(state.requests)}`);
      if (mine !== state.loadId || !byId('vrRows')) return;
      byId('vrRows').innerHTML = d.requests.length ? d.requests.map(r => `<tr class="em-row" data-id-request="${esc(r.id)}" tabindex="0">
        <td data-label="Reference"><strong>${esc(r.reference)}</strong>${r.suspected_spam ? ' <span class="pill pill--red">Possible spam</span>' : ''}</td>
        <td data-label="Requester"><div class="idv-wrap">${esc(r.requester_name)}<br><span class="em-muted">${esc(r.requester_email)}</span></div></td>
        <td data-label="Person">${person(r)}</td><td data-label="Reason">${esc(REASONS[r.reason] || r.reason)}</td><td data-label="Submitted">${timeAgo(r.created_at)}</td>
        <td data-label="Status"><div class="idv-pills">${pill(REQUEST, r.status)}${r.status === 'completed' ? outcome(r.result) : ''}</div></td></tr>`).join('')
        : `<tr><td colspan="6" class="table-empty">${state.requests.q || state.requests.status ? 'No request matches your search.' : 'No verification requests yet. They appear here when someone scans an ID card or enters an ID number on the website.'}</td></tr>`;
      byId('vrPager').innerHTML = pager(d, 'requests');
    } catch (err) { showError(requestsRoot, err); }
  }

  async function openRequest(id) {
    openModal('Verification request', skeleton);
    try {
      const d = await api(`${BASE}/requests/${id}`);
      const r = d.request; const c = d.card;
      state.current = { request: r };
      const open = r.status === 'pending' || r.status === 'under_review';
      const valid = c && c.effective_status === 'active';
      openModal(r.reference, `
        <div class="idv-head">${pill(REQUEST, r.status)}${outcome(d.result)}${r.suspected_spam ? '<span class="pill pill--red">Possible spam: a hidden field was filled in</span>' : ''}<span class="em-muted">Submitted ${when(r.created_at)}</span></div>
        <div class="idv-compare">
          <section><h3 class="em-subhead">Request</h3><dl class="sys-kv">
            <dt>From</dt><dd>${esc(r.requester_name)}</dd><dt>Email</dt><dd><a href="mailto:${esc(r.requester_email)}">${esc(r.requester_email)}</a></dd>
            <dt>Organization</dt><dd>${esc(r.requester_organization || '—')}</dd><dt>Relationship</dt><dd>${esc(r.relationship)}</dd>
            <dt>Reason</dt><dd>${esc(d.reasons[r.reason] || r.reason)}${r.reason_other ? `: ${esc(r.reason_other)}` : ''}</dd><dt>Purpose</dt><dd class="idv-pre">${esc(r.purpose)}</dd>
            <dt>Identified by</dt><dd>${r.lookup_method === 'qr' ? 'Scanned QR code' : `Typed number <code>${esc(r.submitted_staff_id)}</code>`}</dd><dt>Consent given</dt><dd>${when(r.consent_at)}</dd></dl></section>
          <section><h3 class="em-subhead">Company record</h3>${c ? `<div class="idv-record">${c.has_photo ? `<img src="${BASE}/cards/${c.id}/photo?v=${encodeURIComponent(c.updated_at)}" alt="Photograph of ${esc(c.full_name)}">` : ''}<dl class="sys-kv">
            <dt>Name</dt><dd><strong>${esc(c.full_name)}</strong></dd><dt>ID number</dt><dd><code>${esc(c.staff_id)}</code></dd><dt>Position</dt><dd>${esc(c.job_title)}</dd><dt>Department</dt><dd>${esc(c.department)}</dd><dt>Expires</dt><dd>${fmtDate(c.expiry_date)}</dd><dt>Card status</dt><dd>${pill(CARD, c.effective_status)}</dd></dl></div>
            <button type="button" class="idv-link" data-id-card="${esc(c.id)}">Open identity record</button>` : `<p class="form-error">${r.lookup_method === 'qr' ? 'The scanned QR code does not belong to any current card. It may be an old code that was replaced, or a forged card.' : 'No identity record has this number.'}</p>`}</section>
        </div>
        ${open ? `<section class="idv-decide"><h3 class="em-subhead">Decision</h3>
          ${r.status === 'pending' ? `<div class="em-actions">${btn('review', 'Start review')}</div>` : ''}
          ${valid ? '<label class="em-check"><input type="checkbox" id="vrMatch"> <span>I have checked that this identity matches our company records.</span></label>' : `<p class="em-muted">This request cannot be approved: ${c ? `the card is ${esc(CARD[c.effective_status][1].toLowerCase())}` : 'there is no matching record'}.</p>`}
          <div class="field"><label for="vrReason">Reason, if you reject</label><select id="vrReason">${opt('', 'Choose a reason', '')}${Object.entries(d.rejections).map(([k, l]) => opt(k, l, '')).join('')}</select><p class="field__hint">The requester gets a short, polite version of this reason and no other details.</p></div>
          <div class="em-actions">${btn('approve', 'Approve and email result', 'primary', valid ? '' : 'disabled')}${btn('reject', 'Reject and email result', 'danger')}</div></section>` : ''}
        ${d.result ? `<section><h3 class="em-subhead">Result</h3><dl class="sys-kv"><dt>Decided</dt><dd>${when(d.result.decided_at)} by ${esc(d.result.decided_by)}</dd>${d.result.rejection_reason ? `<dt>Reason</dt><dd>${esc(d.rejections[d.result.rejection_reason] || '')}</dd>` : ''}<dt>Result email</dt><dd>${pill(EMAIL, d.result.email_status)} ${esc(d.result.email_error || '')}</dd><dt>Link valid until</dt><dd>${fmtDate(d.result.token_expires_at)}</dd></dl>
          <div class="em-actions">${['approved', 'rejected'].includes(r.status) ? btn('complete', 'Mark as completed', 'primary') : ''}${btn('email', 'Send result email again')}</div></section>`
    : `<p class="em-muted">Confirmation email: ${pill(EMAIL, r.confirmation_status)} ${esc(r.confirmation_error || '')} ${r.confirmation_status === 'sent' ? '' : btn('email', 'Send now')}</p>`}
        <h3 class="em-subhead">Internal notes</h3>${d.notes.length ? `<div class="fb-thread">${d.notes.map(n => `<div class="fb-thread__item fb-thread__item--note"><div class="fb-thread__meta"><strong>${esc(n.admin_username)}</strong> · ${when(n.created_at)}</div><p>${esc(n.note)}</p></div>`).join('')}</div>` : ''}
        <div class="field idv-note"><label for="vrNote">Add a note (only administrators see it)</label><textarea id="vrNote" rows="2" maxlength="3000"></textarea></div><div class="em-actions">${btn('note', 'Add note')}</div>
        <h3 class="em-subhead">History</h3>${logList(d.log)}`);
    } catch (err) { showError(modalBody, err); }
  }

  // ---------- Actions inside the dialog ----------
  async function act(name, b) {
    const c = state.current && state.current.card; const r = state.current && state.current.request;
    const run = async (text, fn) => { busy(b, true, text); try { await fn(); } catch (err) { toast(err.message, 'error', 7000); busy(b, false); return false; } return true; };
    const post = (path, body = {}) => api(BASE + path, { method: 'POST', body: json(body) });
    const refreshCard = () => { if (state.tab === 'cards' && !byId('view-identity').hidden) loadCards(); return openCard(c.id); };
    const refreshRequest = () => { if (!byId('view-verifications').hidden) loadRequests(); return openRequest(r.id); };

    if (name === 'edit') return cardForm(c);
    if (name === 'back') return openCard(c.id);
    if (name === 'ask-suspended' || name === 'ask-revoked') return askReason(name.slice(4));
    if (name === 'ask-cancel') { byId('idvAsk').innerHTML = ''; return undefined; }
    if (name === 'pdf' || name === 'png') {
      const { front, back } = state.current.sides;
      return run('Preparing…', async () => {
        await post(`/cards/${c.id}/print`, { format: name });
        if (name === 'pdf') saveBlob(await cardPdf([front, back]), `${c.staff_id}-id-card.pdf`);
        else { saveBlob(await toBlob(front, 'image/png'), `${c.staff_id}-front.png`); saveBlob(await toBlob(back, 'image/png'), `${c.staff_id}-back.png`); }
        busy(b, false);
      });
    }
    if (name === 'set-status') {
      const status = b.dataset.status; const reason = byId('idvReason').value.trim();
      if (reason.length < 3) { toast('Give a reason first.', 'error'); byId('idvReason').focus(); return undefined; }
      const ok = await confirmDialog(status === 'revoked'
        ? { title: `Permanently revoke ${c.full_name}'s card?`, text: 'This cannot be undone. The card can never be verified again, and result links already sent will stop confirming it.', ok: 'Revoke permanently' }
        : { title: `Suspend ${c.full_name}'s card?`, text: 'It cannot be verified until you reactivate it, and result links already sent will stop confirming it.', ok: 'Suspend card' });
      return ok && run('Saving…', async () => { await post(`/cards/${c.id}/status`, { status, reason }); toast(status === 'revoked' ? 'Card revoked.' : 'Card suspended.', 'success'); refreshCard(); });
    }
    if (name === 'reactivate') {
      if (!await confirmDialog({ title: `Reactivate ${c.full_name}'s card?`, text: 'It can be verified again until its expiry date.', ok: 'Reactivate', tone: 'primary' })) return undefined;
      return run('Saving…', async () => { await post(`/cards/${c.id}/status`, { status: 'active' }); toast('Card reactivated.', 'success'); refreshCard(); });
    }
    if (name === 'reissue') {
      if (!await confirmDialog({ title: 'Issue a new QR code?', text: 'The QR code on every printed copy of this card stops working at once. You will need to print the card again.', ok: 'Issue new QR code' })) return undefined;
      return run('Issuing…', async () => { await post(`/cards/${c.id}/reissue`); toast('New QR code issued. Print the card again.', 'success'); refreshCard(); });
    }
    if (name === 'review') return run('Saving…', async () => { await post(`/requests/${r.id}/review`); refreshRequest(); });
    if (name === 'approve' || name === 'reject') {
      const approve = name === 'approve';
      const body = approve ? { decision: 'approve', confirm_match: byId('vrMatch').checked } : { decision: 'reject', reason: byId('vrReason').value };
      if (approve && !body.confirm_match) { toast('First confirm that the identity matches company records.', 'error'); byId('vrMatch').focus(); return undefined; }
      if (!approve && !body.reason) { toast('Choose a reason for the rejection.', 'error'); byId('vrReason').focus(); return undefined; }
      const ok = await confirmDialog(approve
        ? { title: 'Approve this request?', text: `${r.requester_email} will be emailed a private link showing the person's name, position and staff ID. A decision cannot be changed.`, ok: 'Approve and send', tone: 'primary' }
        : { title: 'Reject this request?', text: `${r.requester_email} will be told that the identity was not verified. A decision cannot be changed.`, ok: 'Reject and send' });
      return ok && run('Sending…', async () => {
        const d = await post(`/requests/${r.id}/decision`, body);
        const done = approve ? 'Request approved' : 'Request rejected';
        if (d.emailed) toast(`${done}. The result was emailed.`, 'success'); else toast(`${done}, but the email was not sent: ${d.emailError}`, 'error', 9000);
        refreshRequest();
      });
    }
    if (name === 'complete') return run('Saving…', async () => { await post(`/requests/${r.id}/complete`); toast('Marked as completed.', 'success'); refreshRequest(); });
    if (name === 'email') return run('Sending…', async () => { await post(`/requests/${r.id}/email`); toast('Email sent.', 'success'); refreshRequest(); });
    if (name === 'note') {
      const note = byId('vrNote').value.trim();
      if (!note) { byId('vrNote').focus(); return undefined; }
      return run('Saving…', async () => { await post(`/requests/${r.id}/notes`, { note }); refreshRequest(); });
    }
    return undefined;
  }

  // ---------- Events ----------
  const LISTS = { cards: [state.cards, fillCards], requests: [state.requests, fillRequests], audit: [state.audit, loadAudit] };
  function onClick(e) {
    const t = e.target;
    const page = t.closest('[data-id-page]');
    if (page) { const [filters, reload] = LISTS[page.dataset.list]; filters.page = Math.max(1, filters.page + Number(page.dataset.idPage)); return reload(); }
    const a = t.closest('[data-id-act]');
    if (a) return act(a.dataset.idAct, a);
    const card = t.closest('[data-id-card]');
    if (card) return openCard(card.dataset.idCard);
    const request = t.closest('[data-id-request]');
    if (request) return openRequest(request.dataset.idRequest);
    if (t.closest('[data-id-reload]')) { if (modalBody.contains(t)) closeDialog(modal); else if (requestsRoot.contains(t)) loadRequests(); else setTab(state.tab); }
    return undefined;
  }
  [cardsRoot, requestsRoot, modalBody].forEach((root) => {
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('tr[data-id-card], tr[data-id-request]')) onClick(e); });
  });
  document.querySelectorAll('[data-id-tab]').forEach(b => b.addEventListener('click', () => { state.audit.page = 1; setTab(b.dataset.idTab); }));
  byId('registerPersonBtn').addEventListener('click', () => cardForm(null));

  // A plain request: a refusal here never opens the sign-in prompt
  async function refreshBadge() {
    if (document.visibilityState !== 'visible' || byId('dashScreen').hidden || !isAdmin()) return;
    try {
      const res = await fetch(`${BASE}/overview`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (res.ok) setBadge((await res.json()).requests);
    } catch { /* offline: try again next time */ }
    if (!byId('view-verifications').hidden && modal.hidden && byId('vrRows') && !document.activeElement.closest('.idv-filters')) fillRequests();
  }
  setInterval(refreshBadge, 60 * 1000);
  setTimeout(refreshBadge, 1500);

  window.IdentityCenter = { loadCards: () => setTab(state.tab), loadRequests };
  if (!byId('view-identity').hidden) window.IdentityCenter.loadCards();
  if (!byId('view-verifications').hidden) loadRequests();
})();
