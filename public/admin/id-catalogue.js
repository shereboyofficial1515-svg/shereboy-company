// public/admin/id-catalogue.js
// Departments, job titles, ID categories and card settings. The lists come from the
// database and are shared with the ID card form (admin/identity.js).
(function () {
  'use strict';
  const { api, json, esc, toast, confirmDialog, openDialog, openForm, setLoading, icon } = window.AdminKit;
  const BASE = '/api/identity-admin';
  const byId = (id) => document.getElementById(id);
  const root = byId('departmentCenter');
  const modal = byId('emailModal');
  const modalBody = byId('emailModalBody');
  const skeleton = '<div class="card"><span class="skeleton"></span><br><span class="skeleton"></span></div>';
  const RULES = { optional: 'Optional', required: 'Required', hidden: 'Not used' };
  const EXTRA = { none: 'No extra section', executive: 'Executive information', management: 'Management information', contractor: 'Contractor information' };
  const ACCENTS = { none: 'None', border: 'Coloured border', band: 'Coloured band at the bottom' };
  const state = { tab: 'departments', q: '', group: '', status: '', scope: '' };
  let data = null;

  /** Everything the forms need: categories, departments, titles, templates, settings, company. */
  async function catalogue(fresh) { if (fresh || !data) data = await api(`${BASE}/catalogue`); return data; }
  /** Every person matching a filter; the list comes in pages. */
  async function people(filter = '') {
    const all = [];
    for (let page = 1; page <= 20; page += 1) {
      const d = await api(`${BASE}/cards?limit=100&page=${page}${filter}`);
      all.push(...d.cards);
      if (all.length >= d.total) break;
    }
    return all.sort((a, b) => a.full_name.localeCompare(b.full_name));
  }
  const onOff = (on) => (on ? '<span class="pill pill--green">On</span>' : '<span class="pill pill--grey">Off</span>');
  const tool = (act, ic, label, id, cls = '') => `<button type="button" class="icon-btn icon-btn--sm ${cls}" data-cat-act="${act}" data-id="${esc(id)}" aria-label="${esc(label)}" title="${esc(label)}">${icon(ic)}</button>`;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  function problem(el, err) { el.innerHTML = `<div class="card em-notice"><p>${esc(err.message)}</p><button type="button" class="btn btn--ghost" data-cat-act="reload">Try again</button></div>`; }
  /** Departments as <optgroup>s, for searchable lists. */
  function departmentOptions(current, { empty = 'No department', all = false } = {}) {
    const list = data.departments.filter(d => all || d.is_active || d.id === current);
    return opt('', empty, current) + data.groups.map((g) => {
      const mine = list.filter(d => d.group_id === g.id);
      return mine.length ? `<optgroup label="${esc(g.name)}">${mine.map(d => opt(d.id, d.name, current)).join('')}</optgroup>` : '';
    }).join('');
  }

  // ---------- Department Management ----------
  function setTab(tab) {
    state.tab = ['departments', 'titles', 'groups'].includes(tab) ? tab : 'departments';
    document.querySelectorAll('[data-dep-tab]').forEach((b) => { const on = b.dataset.depTab === state.tab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
    return load();
  }
  async function load() {
    root.innerHTML = skeleton;
    try { await catalogue(true); } catch (err) { problem(root, err); return; }
    ({ departments: departmentsView, titles: titlesView, groups: groupsView })[state.tab]();
  }
  const bar = (search, filters, act, label) => `<div class="toolbar"><div class="toolbar__search">${icon('search')}<input type="search" id="catQ" placeholder="${search}" aria-label="${search}" value="${esc(state.q)}"></div>${filters}
    <button type="button" class="btn btn--primary" data-cat-act="${act}">${icon('plus')}${label}</button></div>`;
  function wire(fill, map) {
    byId('catQ').addEventListener('input', (e) => { state.q = e.target.value; fill(); });
    Object.entries(map).forEach(([id, key]) => byId(id).addEventListener('change', (e) => { state[key] = e.target.value; fill(); }));
    fill();
  }
  const statusFilter = () => `<select id="catStatus" aria-label="Status">${opt('', 'On and off', state.status)}${opt('on', 'On', state.status)}${opt('off', 'Off', state.status)}</select>`;
  const matches = (x, ...text) => (!state.q.trim() || text.join(' ').toLowerCase().includes(state.q.trim().toLowerCase())) && (!state.status || x.is_active === (state.status === 'on'));
  const table = (heads, id) => `<div class="table-card"><table class="table"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}<th class="col-actions"><span class="sr-only">Actions</span></th></tr></thead><tbody id="${id}"></tbody></table></div>`;

  function departmentsView() {
    root.innerHTML = bar('Search departments', `<select id="catGroup" aria-label="Department category">${opt('', 'All categories', state.group)}${data.groups.map(g => opt(g.id, g.name, state.group)).join('')}</select>${statusFilter()}`, 'department', 'Add department')
      + table(['Department', 'Category', 'Head', 'Status'], 'depRows');
    wire(() => {
      const group = (d) => (data.groups.find(g => g.id === d.group_id) || {}).name || '—';
      const list = data.departments.filter(d => matches(d, d.name, group(d), d.head ? d.head.full_name : '') && (!state.group || d.group_id === state.group));
      byId('depRows').innerHTML = list.length ? list.map(d => `<tr><td class="cell-main"><strong>${esc(d.name)}</strong></td><td data-label="Category">${esc(group(d))}</td>
        <td data-label="Head">${d.head ? `${esc(d.head.full_name)}` : '—'}</td><td data-label="Status">${onOff(d.is_active)}</td>
        <td class="col-actions"><div class="row-actions">${tool('people', 'users', `People in ${d.name}`, d.id)}${tool('department', 'edit', `Edit ${d.name}`, d.id)}${tool('department-off', d.is_active ? 'pause' : 'play', `Turn ${d.is_active ? 'off' : 'on'} ${d.name}`, d.id)}${tool('department-delete', 'trash', `Delete ${d.name}`, d.id, 'icon-btn--danger')}</div></td></tr>`).join('')
        : `<tr><td colspan="5" class="table-empty">${data.departments.length ? 'No department matches your filters.' : 'No departments yet. Press Add department.'}</td></tr>`;
    }, { catGroup: 'group', catStatus: 'status' });
  }
  const categoryName = (id) => (id ? (data.categories.find(c => c.id === id) || {}).name || '—' : 'Every ID category');
  const departmentName = (id) => (id ? (data.departments.find(d => d.id === id) || {}).name || '—' : 'Every department');
  function titlesView() {
    root.innerHTML = bar('Search job titles', `<select id="catScope" aria-label="ID category">${opt('', 'All ID categories', state.scope)}${data.categories.map(c => opt(c.id, c.name, state.scope)).join('')}</select>${statusFilter()}`, 'title', 'Add job title')
      + table(['Job title', 'Offered for', 'Department', 'Status'], 'titleRows');
    wire(() => {
      const list = data.job_titles.filter(t => matches(t, t.title, departmentName(t.department_id), categoryName(t.category_id)) && (!state.scope || !t.category_id || t.category_id === state.scope));
      byId('titleRows').innerHTML = list.length ? list.map(t => `<tr><td class="cell-main"><strong>${esc(t.title)}</strong></td><td data-label="Offered for">${esc(categoryName(t.category_id))}</td><td data-label="Department">${esc(departmentName(t.department_id))}</td><td data-label="Status">${onOff(t.is_active)}</td>
        <td class="col-actions"><div class="row-actions">${tool('title', 'edit', `Edit ${t.title}`, t.id)}${tool('title-delete', 'trash', `Delete ${t.title}`, t.id, 'icon-btn--danger')}</div></td></tr>`).join('')
        : `<tr><td colspan="5" class="table-empty">${data.job_titles.length ? 'No job title matches your filters.' : 'No job titles yet. Press Add job title.'}</td></tr>`;
    }, { catScope: 'scope', catStatus: 'status' });
  }
  function groupsView() {
    root.innerHTML = `<div class="toolbar"><button type="button" class="btn btn--primary" data-cat-act="group">${icon('plus')}Add department category</button></div>${table(['Department category', 'Departments', 'Order'], 'groupRows')}`;
    byId('groupRows').innerHTML = data.groups.map(g => `<tr><td class="cell-main"><strong>${esc(g.name)}</strong></td><td data-label="Departments">${data.departments.filter(d => d.group_id === g.id).length}</td><td data-label="Order">${g.sort_order}</td>
      <td class="col-actions"><div class="row-actions">${tool('group', 'edit', `Edit ${g.name}`, g.id)}${tool('group-delete', 'trash', `Delete ${g.name}`, g.id, 'icon-btn--danger')}</div></td></tr>`).join('') || '<tr><td colspan="4" class="table-empty">No department categories yet.</td></tr>';
  }

  const save = (path, id, body) => api(`${BASE}/${path}${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: json(body) });
  async function remove(path, item, label, reload) {
    if (!await confirmDialog({ title: `Delete ${label}?`, text: 'This removes it from the lists and cannot be undone.' })) return;
    try { await api(`${BASE}/${path}/${item.id}`, { method: 'DELETE' }); toast('Deleted.', 'success'); reload(); } catch (err) { toast(err.message, 'error', 8000); }
  }

  async function departmentForm(d) {
    if (!data.groups.length) { toast('Add a department category first.', 'error'); return; }
    let holders = [];
    try { holders = await people('&status=active'); } catch (err) { toast(err.message, 'error'); return; }
    const able = holders.filter((p) => { const c = data.categories.find(x => x.id === p.category_id); return (!c || c.can_head_department) && ['not_applicable', 'confirmed'].includes(p.authorization_status); });
    if (d && d.head && !able.some(p => p.id === d.head.id)) able.push(d.head);
    openForm({
      title: d ? `Edit ${d.name}` : 'Add department',
      fields: [
        { name: 'name', label: 'Department name', required: true, maxlength: 100, hint: d ? 'A new name is also copied to the ID card records of this department. Cards already printed keep the old name.' : '' },
        { name: 'group_id', label: 'Department category', type: 'select', search: true, required: true, placeholderOption: 'Choose a category', options: data.groups.map(g => ({ value: g.id, label: g.name })) },
        { name: 'head_card_id', label: 'Head of department', type: 'select', search: true, placeholderOption: 'No head', options: able.map(p => ({ value: p.id, label: `${p.full_name} (${p.staff_id})` })), hint: 'People with an active ID card, in an ID category that may head a department.' },
        { name: 'is_active', label: 'Offered on new ID cards', type: 'switch', default: true, hint: 'Turn off to keep the department on existing cards but hide it from new ones.' }
      ],
      initial: d ? { ...d, head_card_id: d.head_card_id || '' } : { group_id: state.group, is_active: true },
      submitLabel: d ? 'Save changes' : 'Add department',
      onSubmit: async (v) => { await save('departments', d && d.id, v); load(); }
    });
  }
  function titleForm(t) {
    openForm({
      title: t ? `Edit ${t.title}` : 'Add job title',
      fields: [
        { name: 'title', label: 'Job title', required: true, maxlength: 100, hint: t ? 'A new wording is also copied to the ID card records that use it.' : '' },
        { name: 'category_id', label: 'Offered for ID category', type: 'select', search: true, placeholderOption: 'Every ID category', options: data.categories.map(c => ({ value: c.id, label: c.name })) },
        { name: 'department_id', label: 'Department', type: 'select', search: true, placeholderOption: 'Every department', options: data.departments.filter(d => d.is_active || (t && t.department_id === d.id)).map(d => ({ value: d.id, label: d.name })) },
        { name: 'is_active', label: 'Offered on new ID cards', type: 'switch', default: true }
      ],
      initial: t ? { ...t, category_id: t.category_id || '', department_id: t.department_id || '' } : { category_id: state.scope, is_active: true },
      submitLabel: t ? 'Save changes' : 'Add job title',
      onSubmit: async (v) => { await save('job-titles', t && t.id, v); load(); }
    });
  }
  function groupForm(g) {
    openForm({
      title: g ? `Edit ${g.name}` : 'Add department category',
      fields: [{ name: 'name', label: 'Name', required: true, maxlength: 100 }, { name: 'sort_order', label: 'Order in lists', type: 'number', hint: 'Lower numbers come first.' }],
      initial: g || { sort_order: (data.groups.length + 1) * 10 }, submitLabel: g ? 'Save changes' : 'Add category',
      onSubmit: async (v) => { await save('department-groups', g && g.id, v); load(); }
    });
  }

  // The people of one department
  async function peopleDialog(d) {
    byId('emailModalTitle').textContent = `People in ${d.name}`;
    modalBody.innerHTML = skeleton;
    if (modal.hidden) openDialog(modal);
    try {
      const [mine, everyone] = await Promise.all([api(`${BASE}/departments/${d.id}/people`), people()]);
      const others = everyone.filter((p) => { const c = data.categories.find(x => x.id === p.category_id); return p.status !== 'revoked' && p.department_id !== d.id && !(c && c.department_rule === 'hidden'); });
      modalBody.innerHTML = `${d.is_active ? `<div class="cat-assign"><div class="field"><label for="catPerson">Assign a person</label><select id="catPerson">${opt('', others.length ? 'Search by name or ID number' : 'Everyone is already here', '')}${others.map(p => opt(p.id, `${p.full_name} (${p.staff_id})${p.department ? `, now in ${p.department}` : ''}`)).join('')}</select></div>
          <button type="button" class="btn btn--primary" data-cat-act="assign" data-id="${d.id}">Assign</button></div>` : '<p class="em-muted">This department is off, so nobody can be added.</p>'}
        ${mine.people.length ? `<ul class="idv-log">${mine.people.map(p => `<li><strong>${esc(p.full_name)}</strong><code>${esc(p.staff_id)}</code><span>${esc(p.job_title)}${d.head_card_id === p.id ? ' · Head of department' : ''}</span>
          <button type="button" class="btn btn--ghost btn--sm cat-remove" data-cat-act="unassign" data-id="${d.id}" data-card="${p.id}">Remove</button></li>`).join('')}</ul>` : '<p class="em-muted">Nobody is assigned to this department yet.</p>'}
        <p class="em-muted">If the department is printed on the card, print a new copy after moving someone. The QR code stays the same.</p>`;
      if (byId('catPerson')) window.Combo.enhance(byId('catPerson'));
    } catch (err) { modalBody.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
  }
  async function assign(btn, body) {
    if (!body.card_id) { toast('Choose a person first.', 'error'); return; }
    setLoading(btn, true);
    try {
      await api(`${BASE}/departments/${btn.dataset.id}/people`, { method: 'POST', body: json(body) });
      toast(body.remove ? 'Removed from the department.' : 'Assigned to the department.', 'success');
      await load();
      peopleDialog(data.departments.find(d => d.id === btn.dataset.id));
    } catch (err) { toast(err.message, 'error', 8000); setLoading(btn, false); }
  }

  // ---------- ID categories (a tab of ID Card Management) ----------
  async function loadCategories(el) {
    el.innerHTML = skeleton;
    try { await catalogue(true); } catch (err) { problem(el, err); return; }
    const template = (c) => { const t = window.CardRender.templateFor(c, data.templates); return t ? `${t.name}${t.id === c.template_id ? '' : ' (default)'}` : 'Built-in plain design'; };
    el.innerHTML = `<div class="toolbar"><button type="button" class="btn btn--primary" data-cat-act="category">${icon('plus')}Add ID category</button></div>
      ${data.can_authorize ? '' : `<div class="notice">${icon('lock')}<div>Categories with executive permissions can only be changed by the main administrator, or an administrator who may confirm executive ID cards.</div></div>`}
      ${table(['Category', 'ID numbers', 'Department', 'Validity', 'Card design', 'Status'], 'categoryRows')}`;
    byId('categoryRows').innerHTML = data.categories.map((c) => {
      const perms = [c.restricted && 'position must be confirmed', c.can_sign && 'may sign', c.can_head_department && 'may head a department'].filter(Boolean).join(', ');
      return `<tr><td class="cell-main"><div class="cat-name"><span class="cat-dot" style="background:${c.accent_color ? esc(c.accent_color) : 'transparent'}"></span><div><strong>${esc(c.name)}</strong>${c.description ? `<br><small class="em-muted">${esc(c.description)}</small>` : ''}${perms ? `<br><small class="em-muted">Permissions: ${esc(perms)}</small>` : ''}</div></div></td>
        <td data-label="ID numbers"><code>${esc(numberFor(c, 1))}</code></td><td data-label="Department">${RULES[c.department_rule]}</td><td data-label="Validity">${c.default_validity_months} months</td><td data-label="Card design">${esc(template(c))}</td><td data-label="Status">${onOff(c.is_active)}</td>
        <td class="col-actions"><div class="row-actions">${tool('category', 'edit', `Edit ${c.name}`, c.id)}${tool('category-delete', 'trash', `Delete ${c.name}`, c.id, 'icon-btn--danger')}</div></td></tr>`;
    }).join('') || '<tr><td colspan="7" class="table-empty">No ID categories yet.</td></tr>';
  }
  const numberFor = (c, n) => `${data.settings.number_prefix || 'SB'}-${c.code}-${String(n).padStart(3, '0')}`;
  function categoryForm(c) {
    const months = (optional) => (v) => ((optional && !v) || (/^\d+$/.test(v) && +v >= 1 && +v <= 120) ? '' : 'Enter a number of months from 1 to 120.');
    openForm({
      title: c ? `Edit ${c.name}` : 'Add ID category',
      fields: [
        { name: 'name', label: 'Category name', required: true, maxlength: 60, placeholder: 'e.g. Intern ID Card' },
        { name: 'code', label: 'Number code', required: true, maxlength: 8, placeholder: 'e.g. INT', hint: `The middle of the company ID number: ${esc(data.settings.number_prefix || 'SB')}-INT-001. It cannot change once cards exist.`, validate: v => (/^[a-z0-9]{2,8}$/i.test(v) ? '' : 'Use 2 to 8 letters or digits.') },
        { name: 'description', label: 'Description', type: 'textarea', rows: 2, maxlength: 500 },
        { name: 'field_set', label: 'Extra section on the form', type: 'select', options: Object.entries(EXTRA).map(([value, label]) => ({ value, label })), hint: 'The executive section always requires the position to be confirmed.' },
        { name: 'classifications', label: 'Classifications', type: 'lines', rows: 4, hint: 'One per line, for example executive classifications, management designations or contractor types. Offered in the extra section.' },
        { name: 'department_rule', label: 'Department', type: 'select', options: Object.entries(RULES).map(([value, label]) => ({ value, label })) },
        { name: 'default_validity_months', label: 'Usual validity in months', required: true, validate: months(false) },
        { name: 'max_validity_months', label: 'Longest validity in months (optional)', validate: months(true) },
        { name: 'accent_style', label: 'Colour on the card', type: 'select', options: Object.entries(ACCENTS).map(([value, label]) => ({ value, label })), hint: 'Drawn over the design. Leave as None when your template already has its own style.' },
        { name: 'accent_color', label: 'Category colour', type: 'color' },
        { name: 'sort_order', label: 'Order in lists', type: 'number' },
        { name: 'is_active', label: 'Offered for new ID cards', type: 'switch', default: true },
        { name: 'restricted', label: 'Position must be confirmed', type: 'switch', hint: 'Cards stay unusable until an authorized administrator confirms the position.' },
        { name: 'can_sign', label: 'Holders may be authorized signatories', type: 'switch' },
        { name: 'can_head_department', label: 'Holders may head a department', type: 'switch' }
      ],
      initial: c ? { ...c, accent_color: c.accent_color || '#0ea5e9', max_validity_months: c.max_validity_months || '' } : { field_set: 'none', classifications: [], department_rule: 'optional', default_validity_months: 24, accent_style: 'none', accent_color: '#0ea5e9', sort_order: (data.categories.length + 1) * 10, is_active: true },
      submitLabel: c ? 'Save changes' : 'Add category',
      onSubmit: async (v) => { await save('categories', c && c.id, v); loadCategories(byId('identityCenter')); }
    });
  }

  // ---------- Card settings (a tab of ID Card Management) ----------
  async function loadSettings(el) {
    el.innerHTML = skeleton;
    try { await catalogue(true); } catch (err) { problem(el, err); return; }
    const s = data.settings; const off = data.can_authorize ? '' : 'disabled';
    const field = (n, label, hint, attrs = '') => `<div class="field"><label for="cs_${n}">${label}</label><input id="cs_${n}" name="${n}" value="${esc(s[n] || '')}" ${attrs} ${off}>${hint ? `<p class="field__hint">${hint}</p>` : ''}</div>`;
    el.innerHTML = `${off ? `<div class="notice">${icon('lock')}<div>These settings appear on every card. Only the main administrator, or an administrator who may confirm executive ID cards, can change them.</div></div>` : ''}
      <form class="settings" id="cardSettings" novalidate>
        <section class="settings-card"><header class="settings-card__head"><h2>Authorized signatory</h2><p>Printed on the back of every ID card.</p></header><div class="settings-card__body">
          ${field('signatory_name', 'Signatory name', '', 'maxlength="100"')}${field('signatory_title', 'Signatory title', '', 'maxlength="100"')}
          <div class="field full"><label for="cs_signature">Signature image</label><div class="cat-signature">${s.has_signature ? `<img src="${BASE}/card-settings/signature?v=${encodeURIComponent(s.updated_at)}" alt="Current signature">` : '<span class="em-muted">No signature uploaded yet.</span>'}</div>
            <input type="file" id="cs_signature" name="signature" accept="image/png,image/jpeg,image/webp" ${off}><p class="field__hint">A PNG with a transparent background works best, up to 3MB. It is stored privately.</p>
            ${s.has_signature ? `<label class="em-check"><input type="checkbox" name="remove_signature" value="true" ${off}> <span>Remove the current signature</span></label>` : ''}</div></div></section>
        <section class="settings-card"><header class="settings-card__head"><h2>Numbers and instructions</h2></header><div class="settings-card__body">
          ${field('number_prefix', 'Company ID number prefix', 'The start of every new number, for example SB in SB-STF-001. Existing numbers do not change.', 'maxlength="6"')}
          <div class="field full"><label for="cs_verification_instructions">Verification instructions</label><textarea id="cs_verification_instructions" name="verification_instructions" rows="2" maxlength="200" ${off}>${esc(s.verification_instructions || '')}</textarea><p class="field__hint">Shown under the QR code when the design includes them.</p></div></div></section>
        <section class="settings-card"><header class="settings-card__head"><h2>Company information</h2><p>Name, CAC registration, tagline, colours, address and contact come from the company profile.</p></header><div class="settings-card__body"><a class="btn btn--ghost" href="#/company">Open the company profile</a></div></section>
        <p class="form-error" id="csError" role="alert" hidden></p>
        <div class="settings-actions"><button class="btn btn--primary" type="submit" ${off}>Save card settings</button></div></form>`;
    byId('cardSettings').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('[type=submit]'); const body = new FormData(e.target); const error = byId('csError');
      if (!e.target.elements.signature.files[0]) body.delete('signature');
      setLoading(btn, true);
      try { await api(`${BASE}/card-settings`, { method: 'PUT', body }); toast('Card settings saved.', 'success'); loadSettings(el); } catch (err) { error.textContent = err.message; error.hidden = false; setLoading(btn, false); }
    });
  }

  // ---------- Events ----------
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat-act]');
    if (!b) return undefined;
    const { catAct: act, id } = b.dataset;
    const dept = data && data.departments.find(d => d.id === id); const title = data && data.job_titles.find(t => t.id === id);
    const group = data && data.groups.find(g => g.id === id); const category = data && data.categories.find(c => c.id === id);
    if (act === 'reload') return root.contains(b) ? load() : window.IdentityCenter.loadCards();
    if (act === 'department') return departmentForm(dept);
    if (act === 'department-off') {
      return save('departments', dept.id, { ...dept, is_active: !dept.is_active }).then(() => { toast(dept.is_active ? `${dept.name} is off. It is no longer offered on new cards.` : `${dept.name} is on again.`, 'success'); load(); }, err => toast(err.message, 'error', 8000));
    }
    if (act === 'department-delete') return remove('departments', dept, `“${dept.name}”`, load);
    if (act === 'people') return peopleDialog(dept);
    if (act === 'assign') return assign(b, { card_id: byId('catPerson').value });
    if (act === 'unassign') return assign(b, { card_id: b.dataset.card, remove: true });
    if (act === 'title') return titleForm(title);
    if (act === 'title-delete') return remove('job-titles', title, `“${title.title}”`, load);
    if (act === 'group') return groupForm(group);
    if (act === 'group-delete') return remove('department-groups', group, `“${group.name}”`, load);
    if (act === 'category') return categoryForm(category);
    if (act === 'category-delete') return remove('categories', category, `“${category.name}”`, () => loadCategories(byId('identityCenter')));
    return undefined;
  });
  document.querySelectorAll('[data-dep-tab]').forEach(b => b.addEventListener('click', () => { state.q = ''; state.status = ''; setTab(b.dataset.depTab); }));

  window.IdCatalogue = { catalogue, people, departmentOptions, numberFor, loadDepartments: () => setTab(state.tab), loadCategories, loadSettings };
  if (!byId('view-departments').hidden) setTab(state.tab);
})();
