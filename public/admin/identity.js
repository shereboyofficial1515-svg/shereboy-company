// public/admin/identity.js
// ID Card Management and Verification Requests. The server decides who may do what and
// whether a card is valid; this file only shows it. Cards are drawn by admin/card-render.js.
(function () {
  'use strict';
  const { api, json, esc, toast, confirmDialog, timeAgo, openDialog, closeDialog, isAdmin, icon } = window.AdminKit;
  const CARD_SIZE = window.CardLayout.CARD;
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
    qr_reissued: 'New QR code issued', qr_downloaded: 'QR code downloaded', card_downloaded: 'ID card downloaded', card_printed: 'ID card printed', position_confirmed: 'Executive position confirmed', position_withdrawn: 'Executive position withdrawn',
    category_created: 'ID category added', category_updated: 'ID category changed', category_deleted: 'ID category deleted', department_created: 'Department added', department_updated: 'Department changed', department_deleted: 'Department deleted',
    department_group_created: 'Department category added', department_group_updated: 'Department category changed', department_group_deleted: 'Department category deleted', job_title_created: 'Job title added', job_title_updated: 'Job title changed', job_title_deleted: 'Job title deleted',
    template_created: 'Card template added', template_updated: 'Card template changed', template_replaced: 'Card artwork replaced', template_restored: 'Card template version restored', template_positioned: 'Card items positioned', template_default: 'Default card template changed', card_settings_updated: 'Card settings changed', request_submitted: 'Request submitted', review_started: 'Review started',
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
    if (on) { b.dataset.label = b.innerHTML; b.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(text)}`; b.disabled = true; } else if (b.dataset.label) { b.innerHTML = b.dataset.label; b.disabled = false; }
  }
  function showError(root, err) {
    root.innerHTML = err.code === 'MIGRATION_REQUIRED'
      ? `<div class="card em-notice"><h2>One step left: update the database</h2><p>${esc(err.message)}</p></div>`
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

  // ---------- ID cards: dashboard ----------
  const FILTERS = { idvQ: 'q', idvStatus: 'status', idvCategory: 'category_id', idvDepartment: 'department_id', idvTitle: 'job_title', idvCreatedFrom: 'created_from', idvCreatedTo: 'created_to', idvExpiresFrom: 'expires_from', idvExpiresTo: 'expires_to' };
  const filtering = () => Object.entries(state.cards).some(([k, v]) => k !== 'page' && v);
  async function loadCards() {
    cardsRoot.innerHTML = skeleton;
    try {
      const [o, cat] = await Promise.all([api(`${BASE}/overview`), window.IdCatalogue.catalogue(true)]);
      setBadge(o.requests);
      const f = state.cards;
      const titles = [...new Set(cat.job_titles.map(t => t.title))];
      const date = (id, label, key) => `<div class="field"><label for="${id}">${label}</label><input type="date" id="${id}" value="${esc(f[key] || '')}"></div>`;
      cardsRoot.innerHTML = `${warnings(o)}
        ${o.cards.unconfirmed ? `<div class="notice notice--warn">${icon('warning')}<div><strong>${o.cards.unconfirmed} executive position${o.cards.unconfirmed === 1 ? ' is' : 's are'} waiting for confirmation.</strong> Until then the card cannot be downloaded or verified. <button type="button" class="idv-link" data-id-act="show-unconfirmed">Show them</button></div></div>` : ''}
        <div class="em-stats">${stat('Total ID cards', o.cards.total)}${stat('Active', o.cards.active)}${stat('Suspended', o.cards.suspended)}${stat('Expired', o.cards.expired)}${stat('Revoked', o.cards.revoked)}</div>
        <div class="em-stats em-stats--tight">${o.categories.map(c => `<button type="button" class="em-stat idv-stat ${f.category_id === c.id ? 'is-active' : ''}" data-id-act="only-category" data-category="${esc(c.id)}" aria-pressed="${f.category_id === c.id}"><span class="em-stat__label">${esc(c.name)}</span><strong>${c.count}</strong></button>`).join('')}</div>
        <div class="card fb-filters idv-filters idv-filters--cards">
          <input class="fb-search" type="search" id="idvQ" placeholder="Search name, company ID number or staff ID number" value="${esc(f.q || '')}" aria-label="Search ID cards">
          <select id="idvStatus" aria-label="Status">${opt('', 'All statuses', f.status)}${Object.entries(CARD).map(([k, v]) => opt(k, v[1], f.status)).join('')}</select>
          <select id="idvCategory" aria-label="ID category">${opt('', 'All ID categories', f.category_id)}${cat.categories.map(c => opt(c.id, c.name, f.category_id)).join('')}${opt('none', 'No category yet', f.category_id)}</select>
          <select id="idvDepartment" aria-label="Department">${window.IdCatalogue.departmentOptions(f.department_id, { empty: 'All departments', all: true })}${opt('none', 'No department', f.department_id)}</select>
          <select id="idvTitle" aria-label="Job designation">${opt('', 'All designations', f.job_title)}${titles.map(t => opt(t, t, f.job_title)).join('')}</select>
          <details class="idv-more" ${f.created_from || f.created_to || f.expires_from || f.expires_to ? 'open' : ''}><summary>Filter by date</summary><div class="idv-dates">${date('idvCreatedFrom', 'Created from', 'created_from')}${date('idvCreatedTo', 'Created to', 'created_to')}${date('idvExpiresFrom', 'Expires from', 'expires_from')}${date('idvExpiresTo', 'Expires to', 'expires_to')}</div></details>
          <button type="button" class="btn btn--ghost btn--sm" id="idvClear" data-id-act="clear-filters" ${filtering() ? '' : 'hidden'}>Clear filters</button>
        </div>
        <div class="table-card idv-scroll"><table class="table idv-table"><thead><tr><th>Name</th><th>Company ID</th><th>Category</th><th>Department</th><th>Designation</th><th>Issued</th><th>Expires</th><th>Status</th><th class="col-actions"><span class="sr-only">Actions</span></th></tr></thead><tbody id="idvRows"><tr><td colspan="9"><span class="skeleton"></span></td></tr></tbody></table><div class="pager" id="idvPager"></div></div>`;
      ['idvCategory', 'idvDepartment', 'idvTitle'].forEach(id => window.Combo.enhance(byId(id)));
      wireFilters(FILTERS, state.cards, fillCards);
      await fillCards();
    } catch (err) { showError(cardsRoot, err); }
  }
  const photoOf = (c) => `${BASE}/cards/${c.id}/photo?v=${encodeURIComponent(c.updated_at)}`;
  const isPrintable = (c) => ['active', 'upcoming'].includes(c.effective_status) && ['not_applicable', 'confirmed'].includes(c.authorization_status);
  const AUTH = { pending: ['amber', 'Position not confirmed'], confirmed: ['green', 'Position confirmed'], withdrawn: ['red', 'Position withdrawn'] };
  const authPill = (c) => (AUTH[c.authorization_status] && c.authorization_status !== 'confirmed' ? ` ${pill(AUTH, c.authorization_status)}` : '');
  async function fillCards() {
    const mine = state.loadId += 1;
    const cat = await window.IdCatalogue.catalogue();
    try {
      const d = await api(`${BASE}/cards?${query(state.cards)}`);
      if (mine !== state.loadId || !byId('idvRows')) return; // a newer search is already running
      byId('idvClear').hidden = !filtering();
      state.rows = d.cards;
      const tool = (act, ic, label, c, extra = '') => `<button type="button" class="icon-btn icon-btn--sm" data-id-act="${act}" data-row="${esc(c.id)}" aria-label="${esc(`${label}: ${c.full_name}`)}" title="${esc(label)}" ${extra}>${icon(ic)}</button>`;
      byId('idvRows').innerHTML = d.cards.length ? d.cards.map((c) => {
        const off = isPrintable(c) ? '' : 'disabled'; const dead = c.status === 'revoked';
        const category = cat.categories.find(x => x.id === c.category_id);
        return `<tr class="em-row" data-id-card="${esc(c.id)}" tabindex="0">
        <td class="cell-main"><div class="row-title"><span class="idv-thumb">${c.has_photo ? `<img src="${photoOf(c)}" alt="" loading="lazy">` : icon('user')}</span><strong>${esc(c.full_name)}</strong></div></td>
        <td data-label="Company ID"><code>${esc(c.staff_id)}</code></td><td data-label="Category">${esc(category ? category.name : '—')}</td><td data-label="Department">${esc(c.department || '—')}</td><td data-label="Designation">${esc(c.job_title)}</td>
        <td data-label="Issued">${fmtDate(c.issue_date)}</td><td data-label="Expires">${fmtDate(c.expiry_date)}</td><td data-label="Status"><div class="idv-pills">${pill(CARD, c.effective_status)}${authPill(c)}</div></td>
        <td class="col-actions"><div class="row-actions idv-actions">${tool('row-view', 'doc', 'View record', c)}${tool('row-preview', 'preview', 'Preview card', c)}${tool('row-edit', 'edit', 'Edit', c, dead ? 'disabled' : '')}${tool('row-pdf', 'download', 'Download print-ready PDF', c, off)}${tool('row-print', 'print', 'Print', c, off)}
          ${c.status === 'suspended' ? tool('row-reactivate', 'play', 'Reactivate', c) : tool('row-suspend', 'pause', 'Suspend', c, dead ? 'disabled' : '')}${tool('row-revoke', 'ban', 'Revoke', c, dead ? 'disabled' : '')}</div></td></tr>`;
      }).join('')
        : `<tr><td colspan="9" class="table-empty">${filtering() ? 'No ID card matches your filters.' : 'No ID cards yet. Press Create ID card to make the first one.'}</td></tr>`;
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

  const TABS = { cards: loadCards, templates: () => window.CardTemplates.load(cardsRoot), categories: () => window.IdCatalogue.loadCategories(cardsRoot), settings: () => window.IdCatalogue.loadSettings(cardsRoot), audit: loadAudit };
  function setTab(tab) {
    state.tab = Object.hasOwn(TABS, tab) ? tab : 'cards';
    document.querySelectorAll('[data-id-tab]').forEach(b => { const on = b.dataset.idTab === state.tab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
    return TABS[state.tab]();
  }

  // ---------- Create and edit ----------
  /** Large camera photographs are reduced before upload: the card needs far fewer pixels. */
  async function readPhoto(file) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Use a JPEG, PNG or WEBP photograph.');
    const url = URL.createObjectURL(file);
    let img;
    try { img = await window.CardRender.loadImage(url); } catch { throw new Error('This photograph could not be opened. Choose another file.'); }
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const small = Math.min(img.naturalWidth, img.naturalHeight) < 300;
    if (k === 1 && file.size < 1.5 * 1048576) return { img, file, url, small };
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    return { img: c, file: new File([blob], 'photo.jpg', { type: 'image/jpeg' }), url, small };
  }
  const plusMonths = (date, months) => { const [y, m, d] = date.split('-').map(Number); const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate(); return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10); };
  const EXTRA = {
    executive: ['Executive information', 'Executive classification'], management: ['Management information', 'Management designation'], contractor: ['Contractor information', 'Contractor type']
  };
  async function cardForm(card) {
    openModal(card ? `Edit ${card.full_name}` : 'Create an ID card', skeleton);
    let cat;
    try { cat = await window.IdCatalogue.catalogue(true); } catch (err) { showError(modalBody, err); return; }
    const c = card || {}; const co = cat.company;
    const now = new Date(); const todayIso = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const req = ' <span class="req" aria-hidden="true">*</span>';
    const f = (name, label, attrs = '', hint = '', value = c[name]) => `<div class="field"><label for="idf_${name}">${label}</label><input id="idf_${name}" name="${name}" value="${esc(value || '')}" ${attrs}>${hint ? `<p class="field__hint">${hint}</p>` : ''}</div>`;
    const fact = (k, v) => `<dt>${k}</dt><dd>${v ? esc(v) : '<span class="em-muted">Not entered</span>'}</dd>`;
    const usable = cat.categories.filter(x => x.id === c.category_id || (x.is_active && (!x.restricted || cat.can_authorize)));
    const fixed = cat.categories.find(x => x.id === c.category_id);
    openModal(card ? `Edit ${c.full_name}` : 'Create an ID card', `<form class="form idf" id="idCardForm" novalidate>
      <section class="idf-section"><h3><b>A</b> Company information</h3><p class="em-muted">Filled in from the <a href="#/company">company profile</a>.</p>
        <dl class="sys-kv">${fact('Company', co.company_name)}${fact('CAC registration type', co.cac_registration_type)}${fact('CAC number', co.cac_number)}${fact('Tagline', co.tagline)}${fact('Address', co.address)}<dt>Brand colours</dt><dd>${[co.brand_primary_color, co.brand_secondary_color].filter(Boolean).map(h => `<span class="idf-swatch" style="background:${esc(h)}"></span>${esc(h)}`).join(' ')}</dd></dl></section>
      <section class="idf-section"><h3><b>B</b> Cardholder</h3>
        ${fixed ? `<p>ID category: <strong>${esc(fixed.name)}</strong></p>` : `<div class="field"><label for="idf_category_id">ID category${req}</label><select id="idf_category_id" name="category_id" required>${opt('', 'Choose the ID category', c.category_id)}${usable.map(x => opt(x.id, x.name, c.category_id)).join('')}</select><p class="field__hint" id="idfCategoryHint">${cat.can_authorize ? 'The category decides which details are asked for.' : 'CEO and executive cards can only be created by an administrator who may confirm executive ID cards.'}</p></div>`}
        <div class="field"><label for="idf_photo">Passport photograph${card ? '' : req}</label><div class="idv-photo"><span class="idv-photo__frame" id="idPhotoPreview">${c.has_photo ? `<img src="${photoOf(c)}" alt="Current photograph">` : ''}</span>
          <div><input type="file" id="idf_photo" name="photo" accept="image/jpeg,image/png,image/webp"><p class="field__hint" id="idfPhotoHint">JPEG, PNG or WEBP. A plain background works best. It is stored privately.</p></div></div></div>
        ${f('full_name', `Full name${req}`, 'maxlength="100" required autocomplete="off"')}
        <div class="form-row"><div class="field" data-when="department"><label for="idf_department_id">Department<span id="idfDepReq"></span></label><select id="idf_department_id" name="department_id">${window.IdCatalogue.departmentOptions(c.department_id, { empty: c.department && !c.department_id ? `Keep “${c.department}”` : 'No department' })}</select></div>
          <div class="field"><label for="idf_job_title_id">Job title or designation${req}</label><select id="idf_job_title_id" name="job_title_id" required></select><p class="field__hint">Type a new title to add it to the list.</p></div></div>
        <div class="form-row"><div class="field"><span class="field__label">Company ID number</span><p class="idf-number"><code id="idfNumber">${esc(c.staff_id || '—')}</code></p><p class="field__hint">${card ? 'Printed on the card and used for verification. It never changes.' : 'Given automatically when you save. Printed on the card and used for verification.'}</p></div>
          ${f('employee_number', 'Staff ID number (optional)', 'maxlength="40" autocomplete="off"', 'Your own internal personnel number, if you use one. It is separate from the company ID number.')}</div>
        <div class="idf-extra" id="idfExtra" hidden><h4 id="idfExtraTitle"></h4>
          <div class="form-row"><div class="field" data-when="classification"><label for="idf_classification" id="idfClassLabel"></label><select id="idf_classification" name="classification"></select></div>
            <div data-when="executive">${f('designation', 'Executive designation', 'maxlength="100"', 'For example: Founder and Chief Executive Officer.')}</div>
            <div data-when="executive">${f('executive_number', 'Executive ID number', 'maxlength="40" autocomplete="off"')}</div>
            <div data-when="leader">${f('appointment_date', 'Date of appointment', 'type="date"')}</div><div data-when="leader">${f('office', 'Office or business unit', 'maxlength="120"')}</div>
            <div data-when="contractor">${f('contractor_organization', 'Contractor\'s organization', 'maxlength="120"')}</div><div data-when="contractor">${f('contract_reference', 'Contract reference', 'maxlength="120"')}</div></div>
          <p class="em-muted" data-when="executive">Authorization status: ${c.authorization_status && AUTH[c.authorization_status] ? pill(AUTH, c.authorization_status) : 'the position must be confirmed after saving'}. The category alone gives no authority.</p></div>
        <label class="em-check" data-when="sign"><input type="checkbox" name="is_signatory" value="true" ${c.is_signatory ? 'checked' : ''} ${cat.can_authorize ? '' : 'disabled'}> <span>Authorized signatory of the company</span></label>
        <div class="form-row">${f('issue_date', `Issue date${req}`, 'type="date" required', '', c.issue_date || todayIso)}${f('expiry_date', `Expiry date${req}`, 'type="date" required')}</div><p class="field__hint" id="idfValidity"></p></section>
      <section class="idf-section"><h3><b>C</b> Card design</h3><p class="em-muted" id="idfDesign"></p><div class="idv-sides" id="idfPreview" aria-label="Card preview"></div><p class="em-muted">Live preview. The QR code marked SAMPLE is replaced by the real one when you save.</p></section>
      <p class="form-error" id="idFormError" role="alert" hidden></p>
      <div class="em-actions"><button type="submit" class="btn btn--primary">${card ? 'Save changes' : 'Create ID card'}</button>${card ? btn('back', 'Cancel') : ''}</div></form>`);

    const form = byId('idCardForm'); const el = form.elements; const error = byId('idFormError');
    let photo = null; let reading = null; let expiryTouched = !!card; let drawId = 0;
    const category = () => fixed || cat.categories.find(x => x.id === el.category_id.value) || null;
    const show = (key, on) => form.querySelectorAll(`[data-when="${key}"]`).forEach((n) => { n.hidden = !on; });
    // Job titles offered for this category and department
    function titles() {
      const k = category(); const dept = k && k.department_rule === 'hidden' ? '' : el.department_id.value; const cur = el.job_title_id.value || c.job_title_id;
      const list = cat.job_titles.filter(t => t.id === c.job_title_id || (t.is_active && (!t.category_id || (k && t.category_id === k.id)) && (!t.department_id || t.department_id === dept)));
      el.job_title_id.innerHTML = opt('', card && !c.job_title_id ? `Keep “${c.job_title}”` : k ? 'Choose or type a job title' : 'Choose the ID category first', '') + list.map(t => opt(t.id, t.title, cur)).join('');
      window.Combo.enhance(el.job_title_id, { createLabel: 'Add job title', onCreate: addTitle }).refresh();
    }
    async function addTitle(title) {
      if (!category()) { toast('Choose the ID category first.', 'error'); return; }
      try {
        const { job_title: t } = await api(`${BASE}/job-titles`, { method: 'POST', body: json({ title, category_id: category().id }) });
        cat.job_titles.push(t); titles(); el.job_title_id.value = t.id; window.Combo.enhance(el.job_title_id).refresh(); preview();
        toast(`“${t.title}” was added to the job titles.`, 'success');
      } catch (err) { toast(err.message, 'error', 7000); }
    }
    function validity() {
      const k = category();
      if (k && !expiryTouched && el.issue_date.value) el.expiry_date.value = plusMonths(el.issue_date.value, k.default_validity_months);
      byId('idfValidity').textContent = k ? `Usually ${k.default_validity_months} months for this category${k.max_validity_months ? `, and never more than ${k.max_validity_months}` : ''}. You can choose another expiry date.` : '';
    }
    function arrange() {
      const k = category(); const set = k ? k.field_set : 'none';
      show('department', !k || k.department_rule !== 'hidden'); byId('idfDepReq').innerHTML = k && k.department_rule === 'required' ? req : '';
      byId('idfExtra').hidden = set === 'none'; show('executive', set === 'executive'); show('leader', set === 'executive' || set === 'management'); show('contractor', set === 'contractor'); show('sign', !!(k && k.can_sign));
      if (set !== 'none') {
        byId('idfExtraTitle').textContent = EXTRA[set][0]; byId('idfClassLabel').innerHTML = EXTRA[set][1] + req;
        const cur = el.classification.value || c.classification; const list = k.classifications.concat(c.classification && !k.classifications.includes(c.classification) ? [c.classification] : []);
        el.classification.innerHTML = opt('', 'Choose', '') + list.map(v => opt(v, v, cur)).join('');
        show('classification', list.length > 0);
      }
      if (!card) byId('idfNumber').textContent = k ? window.IdCatalogue.numberFor(k, k.last_number + 1) : '—';
      titles(); validity(); preview();
    }
    let timer;
    function preview() { clearTimeout(timer); timer = setTimeout(drawPreview, 250); }
    async function drawPreview() {
      const box = byId('idfPreview'); if (!box) return;
      const mine = drawId += 1; const k = category(); const template = window.CardRender.templateFor(k, cat.templates);
      const text = (n) => (el[n] && !(el[n].closest('[data-when]') || {}).hidden ? el[n].value.trim() : '');
      const chosen = (n) => (el[n].value ? el[n].options[el[n].selectedIndex].textContent : '');
      const shown = { ...c, full_name: text('full_name') || 'Full name', job_title: chosen('job_title_id') || c.job_title || 'Job title', department: k && k.department_rule === 'hidden' ? '' : chosen('department_id') || (c.department_id ? '' : c.department), staff_id: byId('idfNumber').textContent, employee_number: text('employee_number'),
        classification: text('classification'), executive_number: text('executive_number'), issue_date: text('issue_date'), expiry_date: text('expiry_date') };
      byId('idfDesign').innerHTML = `Design: <strong>${template ? esc(template.name) : 'built-in plain design'}</strong>, 54 × 85.6 mm portrait. The design is set for each ID category under Card Templates.`;
      try {
        const d = await window.CardRender.prepare({ card: shown, category: k, catalogue: cat, template, photo: photo && photo.img });
        if (mine === drawId && byId('idfPreview')) showSides(box, d, 160);
      } catch (err) { if (mine === drawId) box.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
    }
    if (el.category_id) { window.Combo.enhance(el.category_id); el.category_id.addEventListener('change', arrange); }
    window.Combo.enhance(el.department_id);
    el.department_id.addEventListener('change', titles);
    el.issue_date.addEventListener('change', validity);
    el.expiry_date.addEventListener('input', () => { expiryTouched = true; });
    form.addEventListener('input', preview); form.addEventListener('change', preview);
    el.photo.addEventListener('change', async () => {
      const file = el.photo.files[0]; const hint = byId('idfPhotoHint');
      photo = null; hint.className = 'field__hint';
      if (!file) return;
      hint.textContent = 'Reading the photograph…';
      try {
        reading = readPhoto(file); photo = await reading;
        byId('idPhotoPreview').innerHTML = `<img src="${photo.url}" alt="Chosen photograph">`;
        hint.textContent = photo.small ? 'This photograph is small and may print blurred. Use at least 300 × 385 pixels if you can.' : 'Photograph ready.';
      } catch (err) { el.photo.value = ''; hint.textContent = err.message; hint.className = 'field__error'; }
      preview();
    });
    if (card) el.expiry_date.value = c.expiry_date;
    arrange();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await Promise.resolve(reading).then((p) => { photo = photo || (el.photo.files[0] ? p : null); }, () => {}); // a large photograph may still be loading
      const k = category();
      const checks = [['category_id', !k, 'Choose an ID category.'], ['photo', !card && !photo, 'Choose a passport photograph.'], ['full_name', el.full_name.value.trim().length < 2, 'Enter the full name.'], ['department_id', k && k.department_rule === 'required' && !el.department_id.value, 'Choose a department.'],
        ['job_title_id', !el.job_title_id.value && !(card && !c.job_title_id), 'Choose a job title.'], ['classification', k && k.field_set !== 'none' && k.classifications.length && !el.classification.value, `Choose the ${k && EXTRA[k.field_set] ? EXTRA[k.field_set][1].toLowerCase() : 'classification'}.`],
        ['issue_date', !el.issue_date.value, 'Choose the issue date.'], ['expiry_date', !el.expiry_date.value, 'Choose the expiry date.'], ['expiry_date', el.expiry_date.value <= el.issue_date.value, 'The expiry date must be after the issue date.'],
        ['expiry_date', k && k.max_validity_months && !(c.expiry_date === el.expiry_date.value && c.issue_date === el.issue_date.value) && el.expiry_date.value > plusMonths(el.issue_date.value || todayIso, k.max_validity_months), `This category can be valid for up to ${k && k.max_validity_months} months.`]];
      const bad = checks.find(x => x[1]);
      error.textContent = bad ? bad[2] : ''; error.hidden = !bad;
      if (bad) { if (el[bad[0]]) el[bad[0]].focus(); return; }
      const body = new FormData(form);
      body.delete('photo'); if (photo) body.set('photo', photo.file);
      const save = form.querySelector('[type=submit]');
      busy(save, true, 'Saving…');
      try {
        const { card: saved } = await api(`${BASE}/cards${card ? `/${c.id}` : ''}`, { method: card ? 'PUT' : 'POST', body });
        toast(card ? 'Changes saved.' : `${saved.full_name} is registered as ${saved.staff_id}.`, 'success');
        if (state.tab === 'cards' && !byId('view-identity').hidden) loadCards();
        openCard(saved.id);
      } catch (err) { error.textContent = err.message; error.hidden = false; error.scrollIntoView({ block: 'nearest' }); busy(save, false); }
    });
  }

  // ---------- Drawing ----------
  function showSides(box, d, dpi) {
    box.innerHTML = '';
    [['front', 'Front of the ID card'], ['back', 'Back of the ID card']].forEach(([side, label]) => { const c = window.CardRender.render(d, side, { dpi, slot: true }); c.className = 'idv-side'; c.setAttribute('role', 'img'); c.setAttribute('aria-label', label); box.appendChild(c); });
  }
  async function design(card) {
    const cat = await window.IdCatalogue.catalogue();
    const category = cat.categories.find(x => x.id === card.category_id) || null;
    return window.CardRender.prepare({ card, category, catalogue: cat, template: window.CardRender.templateFor(category, cat.templates) });
  }
  /** Makes one kind of file. The server first checks that the card may be handed out, and records it. */
  async function produce(card, format) {
    const { render, pngFile, pdfFile, sideBySide, save, print } = window.CardRender;
    const d = await design(card);
    await api(`${BASE}/cards/${card.id}/print`, { method: 'POST', body: json({ format, design: d.design }) });
    const both = (o) => [render(d, 'front', o), render(d, 'back', o)];
    const name = card.staff_id;
    if (format === 'pdf') save(await pdfFile(both({ dpi: 600 }), 0), `${name}-id-card.pdf`);
    if (format === 'bleed') save(await pdfFile(both({ dpi: 600, bleed: CARD_SIZE.bleed }), CARD_SIZE.bleed), `${name}-id-card-bleed.pdf`);
    if (format === 'front' || format === 'back') save(await pngFile(render(d, format, { dpi: 300 }), 300), `${name}-${format}.png`);
    if (format === 'both') save(await pngFile(sideBySide(...both({ dpi: 300 }), 300), 300), `${name}-front-and-back.png`);
    if (format === 'print') await print(both({ dpi: 600 }));
  }

  // ---------- One card ----------
  async function previewCard(c) {
    openModal(`${c.full_name}: card preview`, `<div class="idv-sides idv-sides--large" id="idvSides">${skeleton}</div><p class="em-muted">Actual size: 54 × 85.6 mm.${isPrintable(c) ? '' : ' Downloads are off for this card.'}</p><div class="em-actions">${btn('row-view', 'Open the record', 'primary', `data-row="${esc(c.id)}"`)}</div>`);
    const d = await design(c).catch(err => err); const box = byId('idvSides');
    if (!box) return;
    if (d instanceof Error) box.innerHTML = `<p class="form-error">${esc(d.message)}</p>`; else showSides(box, d, 300);
  }
  async function openCard(id, then) {
    openModal('ID card', skeleton);
    try {
      const [d, cat] = await Promise.all([api(`${BASE}/cards/${id}`), window.IdCatalogue.catalogue()]);
      const c = d.card; const category = cat.categories.find(x => x.id === c.category_id);
      state.current = { card: c };
      const s = c.effective_status; const auth = c.authorization_status; const printable = isPrintable(c);
      const row = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
      const restricted = category && category.restricted; const may = !restricted || cat.can_authorize;
      openModal(c.full_name, `
        <div class="idv-head">${pill(CARD, s)}${authPill(c)} <code>${esc(c.staff_id)}</code>${c.status_reason && c.status !== 'active' ? `<span class="em-muted">Reason: ${esc(c.status_reason)}</span>` : ''}</div>
        ${['pending', 'withdrawn'].includes(auth) && c.status !== 'revoked' ? `<div class="idv-ask"><strong>${auth === 'pending' ? 'This executive position has not been confirmed' : 'This executive position was withdrawn'}</strong><p class="em-muted">The card cannot be downloaded, printed or verified until ${cat.can_authorize ? 'you confirm that this person holds the position' : 'an administrator who may confirm executive ID cards confirms it'}. Check the name, classification and designation below first.</p>${cat.can_authorize ? `<div class="em-actions">${btn('confirm-position', 'Confirm this position', 'primary')}${auth === 'pending' ? btn('ask-withdraw', 'Refuse') : ''}</div>` : ''}</div>` : ''}
        <div class="idv-sides" id="idvSides" aria-busy="true"><span class="skeleton idv-side"></span><span class="skeleton idv-side"></span></div>
        ${printable ? `<div class="em-actions">${btn('pdf', 'Print-ready PDF', 'primary', 'data-format="pdf"')}${btn('print', 'Print', 'ghost', 'data-format="print"')}${btn('front', 'Front (PNG)', 'ghost', 'data-format="front"')}${btn('back-side', 'Back (PNG)', 'ghost', 'data-format="back"')}${btn('both', 'Front and back (PNG)', 'ghost', 'data-format="both"')}${btn('bleed', 'PDF with bleed for a print shop', 'ghost', 'data-format="bleed"')}<a class="btn btn--ghost btn--sm" href="${BASE}/cards/${c.id}/qr.png" download>QR code (PNG)</a><a class="btn btn--ghost btn--sm" href="${BASE}/cards/${c.id}/qr.svg" download>QR code (SVG)</a></div>
        <p class="em-muted">Print at 100% (“Actual size”) on portrait 54 × 85.6 mm card stock: page 1 is the front, page 2 the back. PNG files are 300 DPI.</p>` : `<p class="em-muted">Downloads are off because ${['active', 'upcoming'].includes(s) ? 'the executive position is not confirmed' : `this card is ${esc(CARD[s][1].toLowerCase())}`}.</p>`}
        <dl class="sys-kv idv-kv">${row('ID category', category ? esc(category.name) : 'Not set. Edit the card to choose one.')}${row('Designation', esc(c.job_title))}${row('Department', esc(c.department || 'None'))}${row('Staff ID number', c.employee_number && `<code>${esc(c.employee_number)}</code>`)}
          ${row(category && EXTRA[category.field_set] ? EXTRA[category.field_set][1] : 'Classification', esc(c.classification || ''))}${row('Executive designation', esc(c.designation || ''))}${row('Executive ID number', c.executive_number && `<code>${esc(c.executive_number)}</code>`)}${row('Appointed', c.appointment_date && fmtDate(c.appointment_date))}${row('Office', esc(c.office || ''))}
          ${row('Authorized signatory', c.is_signatory && 'Yes')}${row('Organization', esc(c.contractor_organization || ''))}${row('Contract', esc(c.contract_reference || ''))}${row('Position', auth === 'confirmed' && `Confirmed by ${esc(c.authorized_by)}, ${when(c.authorized_at)}`)}
          ${row('Valid', `${fmtDate(c.issue_date)} to ${fmtDate(c.expiry_date)}`)}${row('Created', `${when(c.created_at)} by ${esc(c.created_by)}`)}${row('QR code issued', when(c.token_issued_at))}</dl>
        ${c.status === 'revoked' ? '<p class="em-muted">This card is permanently revoked. Create a new card if the person needs one.</p>' : `<div class="em-actions">${may ? btn('edit', 'Edit details') + btn('reissue', 'Issue a new QR code') : ''}${c.status === 'suspended' ? (may ? btn('reactivate', 'Reactivate') : '') : btn('ask-suspended', 'Suspend')}${auth === 'confirmed' && cat.can_authorize ? btn('ask-withdraw', 'Withdraw the position') : ''}${may ? btn('ask-revoked', 'Revoke permanently', 'danger') : ''}</div>
        ${may ? '' : '<p class="em-muted">Only an administrator who may confirm executive ID cards can change this card. Anyone may suspend it.</p>'}<div id="idvAsk"></div>`}
        <h3 class="em-subhead">Verification requests</h3>${d.requests.length ? `<ul class="idv-log">${d.requests.map(r => `<li><button type="button" class="idv-link" data-id-request="${esc(r.id)}">${esc(r.reference)}</button> ${pill(REQUEST, r.status)}<span>${when(r.created_at)}</span></li>`).join('')}</ul>` : '<p class="em-muted">No one has asked to verify this person.</p>'}
        <h3 class="em-subhead">History</h3>${logList(d.log)}`);
      if (then && byId('idvAsk')) askReason(then);
      const sides = await design(c).catch(err => err);
      const box = byId('idvSides');
      if (!box || state.current.card !== c) return;
      box.setAttribute('aria-busy', 'false');
      if (sides instanceof Error) box.innerHTML = `<p class="form-error">${esc(sides.message)}</p>`; else showSides(box, sides, 220);
    } catch (err) { showError(modalBody, err); }
  }

  const ASK = {
    revoked: ['Reason for revoking this card', 'e.g. Left the company', 'Revoke permanently'], suspended: ['Reason for suspending this card', 'e.g. Card reported lost', 'Suspend card'],
    withdraw: ['Reason for not recognizing this position', 'e.g. Appointment ended', 'Withdraw the position']
  };
  const askReason = (what) => {
    const [label, example, ok] = ASK[what];
    byId('idvAsk').innerHTML = `<div class="idv-ask"><div class="field"><label for="idvReason">${label}</label><input id="idvReason" maxlength="300" placeholder="${example}"><p class="field__hint">Kept in the audit log. Requesters never see it.</p></div>
      <div class="em-actions">${what === 'withdraw' ? btn('withdraw-position', ok, 'danger') : btn('set-status', ok, 'danger', `data-status="${what}"`)}${btn('ask-cancel', 'Cancel')}</div></div>`;
    byId('idvAsk').scrollIntoView({ block: 'nearest' }); byId('idvReason').focus();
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
      const confirmed = c && ['not_applicable', 'confirmed'].includes(c.authorization_status);
      const valid = c && c.effective_status === 'active' && confirmed;
      openModal(r.reference, `
        <div class="idv-head">${pill(REQUEST, r.status)}${outcome(d.result)}${r.suspected_spam ? '<span class="pill pill--red">Possible spam: a hidden field was filled in</span>' : ''}<span class="em-muted">Submitted ${when(r.created_at)}</span></div>
        <div class="idv-compare">
          <section><h3 class="em-subhead">Request</h3><dl class="sys-kv">
            <dt>From</dt><dd>${esc(r.requester_name)}</dd><dt>Email</dt><dd><a href="mailto:${esc(r.requester_email)}">${esc(r.requester_email)}</a></dd>
            <dt>Organization</dt><dd>${esc(r.requester_organization || '—')}</dd><dt>Relationship</dt><dd>${esc(r.relationship)}</dd>
            <dt>Reason</dt><dd>${esc(d.reasons[r.reason] || r.reason)}${r.reason_other ? `: ${esc(r.reason_other)}` : ''}</dd><dt>Purpose</dt><dd class="idv-pre">${esc(r.purpose)}</dd>
            <dt>Identified by</dt><dd>${r.lookup_method === 'qr' ? 'Scanned QR code' : `Typed number <code>${esc(r.submitted_staff_id)}</code>`}</dd><dt>Consent given</dt><dd>${when(r.consent_at)}</dd></dl></section>
          <section><h3 class="em-subhead">Company record</h3>${c ? `<div class="idv-record">${c.has_photo ? `<img src="${BASE}/cards/${c.id}/photo?v=${encodeURIComponent(c.updated_at)}" alt="Photograph of ${esc(c.full_name)}">` : ''}<dl class="sys-kv">
            <dt>Name</dt><dd><strong>${esc(c.full_name)}</strong></dd><dt>Company ID number</dt><dd><code>${esc(c.staff_id)}</code></dd><dt>Position</dt><dd>${esc(c.job_title)}</dd><dt>Department</dt><dd>${esc(c.department || 'None')}</dd><dt>Expires</dt><dd>${fmtDate(c.expiry_date)}</dd><dt>Card status</dt><dd>${pill(CARD, c.effective_status)}</dd></dl></div>
            <button type="button" class="idv-link" data-id-card="${esc(c.id)}">Open identity record</button>` : `<p class="form-error">${r.lookup_method === 'qr' ? 'The scanned QR code does not belong to any current card. It may be an old code that was replaced, or a forged card.' : 'No identity record has this number.'}</p>`}</section>
        </div>
        ${open ? `<section class="idv-decide"><h3 class="em-subhead">Decision</h3>
          ${r.status === 'pending' ? `<div class="em-actions">${btn('review', 'Start review')}</div>` : ''}
          ${valid ? '<label class="em-check"><input type="checkbox" id="vrMatch"> <span>I have checked that this identity matches our company records.</span></label>' : `<p class="em-muted">This request cannot be approved: ${!c ? 'there is no matching record' : c.effective_status === 'active' ? 'the executive position on the card has not been confirmed' : `the card is ${esc(CARD[c.effective_status][1].toLowerCase())}`}.</p>`}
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

    if (name.startsWith('row-')) {
      const item = (state.rows || []).find(x => x.id === b.dataset.row);
      if (name === 'row-view') return openCard(b.dataset.row);
      if (name === 'row-preview') return previewCard(item);
      if (name === 'row-edit') return cardForm(item);
      if (name === 'row-suspend' || name === 'row-revoke') return openCard(item.id, name === 'row-suspend' ? 'suspended' : 'revoked');
      if (name === 'row-reactivate') { state.current = { card: item }; return act('reactivate', b); }
      b.disabled = true;
      try { await produce(item, name === 'row-print' ? 'print' : 'pdf'); } catch (err) { toast(err.message, 'error', 7000); }
      b.disabled = false; return undefined;
    }
    if (name === 'show-unconfirmed' || name === 'only-category' || name === 'clear-filters') {
      const same = state.cards.category_id === b.dataset.category;
      if (name !== 'only-category') Object.keys(state.cards).forEach((k) => { state.cards[k] = ''; });
      if (name === 'show-unconfirmed') state.cards.authorization = 'pending';
      if (name === 'only-category') state.cards.category_id = same ? '' : b.dataset.category;
      state.cards.page = 1; return loadCards();
    }
    if (name === 'edit') return cardForm(c);
    if (name === 'back') return openCard(c.id);
    if (name === 'ask-suspended' || name === 'ask-revoked') return askReason(name.slice(4));
    if (name === 'ask-cancel') { byId('idvAsk').innerHTML = ''; return undefined; }
    if (name === 'ask-withdraw') return askReason('withdraw');
    if (b.dataset.format) return run('Preparing…', async () => { await produce(c, b.dataset.format); busy(b, false); });
    if (name === 'confirm-position') {
      if (!await confirmDialog({ title: `Confirm that ${c.full_name} is ${c.job_title}?`, text: 'The card can then be printed and verified as an executive ID card. Your name is recorded.', ok: 'Confirm position', tone: 'primary' })) return undefined;
      return run('Saving…', async () => { await post(`/cards/${c.id}/authorization`, { decision: 'confirm', seen_at: c.updated_at }); toast('Position confirmed.', 'success'); refreshCard(); });
    }
    if (name === 'withdraw-position') {
      const reason = byId('idvReason').value.trim();
      if (reason.length < 3) { toast('Give a reason first.', 'error'); byId('idvReason').focus(); return undefined; }
      return run('Saving…', async () => { await post(`/cards/${c.id}/authorization`, { decision: 'withdraw', reason }); toast('The position is no longer recognized.', 'success'); refreshCard(); });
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
        ? { title: 'Approve this request?', text: `${r.requester_email} will be emailed a private link showing the person's name, position and company ID number. A decision cannot be changed.`, ok: 'Approve and send', tone: 'primary' }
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
  document.querySelectorAll('[data-id-tab]').forEach(b => b.addEventListener('click', async () => { if (!await window.CardTemplates.mayLeave()) return; state.audit.page = 1; setTab(b.dataset.idTab); }));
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
