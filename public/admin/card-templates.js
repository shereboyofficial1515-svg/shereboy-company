// public/admin/card-templates.js
// Card Templates (a tab of ID Card Management): upload the front and back artwork, place the
// photograph, name, QR code and other items on it, keep versions and choose who uses it.
(function () {
  'use strict';
  const { api, json, esc, toast, confirmDialog, openDialog, closeDialog, openForm, setLoading, icon } = window.AdminKit;
  const { CARD, SIDES, FONTS, ITEMS, ATTACHMENTS, QR_MIN, defaultLayout, cleanLayout, attachmentZone, blocked, nearEdge } = window.CardLayout;
  const { render, prepare, SAMPLE, loadImage } = window.CardRender;
  const BASE = '/api/identity-admin';
  const byId = (id) => document.getElementById(id);
  const root = byId('identityCenter');
  const modal = byId('emailModal');
  const modalBody = byId('emailModalBody');
  const skeleton = '<div class="card"><span class="skeleton"></span><br><span class="skeleton"></span></div>';
  const ARTWORK = 'image/png,image/jpeg,image/webp';
  let data = null;
  let ed = null; // the open position editor

  const btn = (act, label, id, cls = 'ghost', attrs = '') => `<button type="button" class="btn btn--${cls} btn--sm" data-tpl-act="${act}" data-id="${esc(id || '')}" ${attrs}>${esc(label)}</button>`;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const openModal = (title, html) => { byId('emailModalTitle').textContent = title; modalBody.innerHTML = html; if (modal.hidden) openDialog(modal); };
  const sample = (template, category) => prepare({ card: { ...SAMPLE }, category, catalogue: data, template, sample: true });

  // ---------- List ----------
  async function load(el = root) {
    if (ed && ed.dirty && byId('tplStage')) return; // unsaved positions stay open
    ed = null;
    el.innerHTML = skeleton;
    try { data = await window.IdCatalogue.catalogue(true); } catch (err) { el.innerHTML = `<div class="card em-notice"><p>${esc(err.message)}</p></div>`; return; }
    const plain = !data.templates.some(t => t.is_default);
    el.innerHTML = `<div class="toolbar"><button type="button" class="btn btn--primary" data-tpl-act="new">${icon('upload')}Upload a template</button></div>
      ${plain ? `<div class="notice">${icon('media')}<div><strong>The built-in plain design is in use.</strong> It is only a stand-in. Upload your final front and back design and make it the default; every card then uses it, including cards already created.</div></div>` : ''}
      <div class="tpl-grid">${(plain ? [null] : []).concat(data.templates).map((t) => {
        if (!t) return '<article class="card tpl"><div class="tpl__sides" data-tpl-preview=""></div><h3>Built-in plain design</h3><p class="em-muted">Used for every category without its own template.</p></article>';
        const users = data.categories.filter(c => c.template_id === t.id).map(c => c.name);
        return `<article class="card tpl"><div class="tpl__sides" data-tpl-preview="${esc(t.id)}"></div>
          <h3>${esc(t.name)}</h3><div class="idv-pills">${t.is_default ? '<span class="pill pill--blue">Default</span>' : ''}${t.is_active ? '' : '<span class="pill pill--grey">Off</span>'}<span class="pill pill--grey">Version ${t.current ? t.current.version : '—'}</span></div>
          ${t.description ? `<p class="em-muted">${esc(t.description)}</p>` : ''}<p class="em-muted">${users.length ? `Used for: ${esc(users.join(', '))}` : t.is_default ? 'Used for every category without its own template.' : 'Not assigned to a category yet.'}</p>
          <div class="em-actions">${btn('edit', 'Position items', t.id, 'primary')}${btn('replace', 'Replace artwork', t.id)}${btn('details', 'Name and categories', t.id)}${btn('versions', 'Versions', t.id)}${t.is_default || !t.is_active ? '' : btn('default', 'Make default', t.id)}</div></article>`;
      }).join('')}</div>`;
    el.querySelectorAll('[data-tpl-preview]').forEach(async (box) => {
      const t = data.templates.find(x => x.id === box.dataset.tplPreview) || null;
      try {
        const d = await sample(t, t ? data.categories.find(c => c.template_id === t.id) : null);
        SIDES.forEach((side) => { const c = render(d, side, { dpi: 130, slot: true }); c.className = 'idv-side'; c.setAttribute('role', 'img'); c.setAttribute('aria-label', `${side === 'front' ? 'Front' : 'Back'} with sample details`); box.appendChild(c); });
      } catch (err) { box.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
    });
  }

  // ---------- Upload ----------
  /** Reads a chosen design and says what is wrong with its shape or resolution. */
  async function inspect(file) {
    if (!ARTWORK.split(',').includes(file.type)) return { error: 'Use a PNG, JPEG or WEBP image. Export a PDF, PSD or AI design as PNG first.' };
    if (file.size > 10 * 1048576) return { error: 'The design can be up to 10MB.' };
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url); const w = img.naturalWidth; const h = img.naturalHeight; const r = w / h;
      if (r > 0.9) return { error: `This design is ${w > h ? 'landscape' : 'square'}. The card is portrait, 54 mm wide and 85.6 mm high.` };
      const trim = CARD.w / CARD.h; const full = (CARD.w + CARD.bleed * 2) / (CARD.h + CARD.bleed * 2);
      const bleed = Math.abs(r - full) < Math.abs(r - trim) ? CARD.bleed : 0; const off = Math.abs(r / (bleed ? full : trim) - 1);
      const dpi = Math.round(w / ((CARD.w + bleed * 2) / 25.4));
      const notes = [off > 0.02 && `Its shape differs from the card by ${Math.round(off * 100)}%, so it will be stretched to fit.`, dpi < 290 && `Its resolution is about ${dpi} DPI. For sharp printing use 300 DPI: ${bleed ? '709 × 1082' : '638 × 1011'} pixels or more.`].filter(Boolean);
      return { bleed, text: `${w} × ${h} pixels.${notes.length ? ` ${notes.join(' ')}` : ' Good for printing.'}`, warn: !!notes.length };
    } catch { return { error: 'This image could not be opened.' }; } finally { URL.revokeObjectURL(url); }
  }
  function uploadForm(t) {
    const file = (side) => `<div class="field"><label for="tpl_${side}">${side === 'front' ? 'Front' : 'Back'} design</label><input type="file" id="tpl_${side}" name="${side}" accept="${ARTWORK}"><p class="field__hint" data-note="${side}">${t ? 'Leave empty to keep the current one.' : 'PNG, JPEG or WEBP, up to 10MB.'}</p></div>`;
    openModal(t ? `Replace the artwork of ${t.name}` : 'Upload a template', `<form class="form" id="tplForm" novalidate>
      ${t ? '<p class="em-muted">This creates a new version. The positions of the items stay the same, and you can go back to the old version at any time.</p>' : '<div class="field"><label for="tpl_name">Template name <span class="req" aria-hidden="true">*</span></label><input id="tpl_name" name="name" maxlength="100" placeholder="e.g. Staff card 2027"></div><div class="field"><label for="tpl_description">Notes (optional)</label><input id="tpl_description" name="description" maxlength="300"></div>'}
      <p class="em-muted">Upload the design without a sample photograph, name or QR code. You place those next. The finished card is portrait, 54 × 85.6 mm; artwork with a 3 mm bleed is 60 × 91.6 mm.</p>
      <div class="form-row">${file('front')}${file('back')}</div>
      ${t ? '' : `<div class="field"><label for="tpl_bleed">Artwork size</label><select id="tpl_bleed">${opt(0, 'Finished card size, 54 × 85.6 mm', 0)}${opt(CARD.bleed, 'With 3 mm bleed on every side, 60 × 91.6 mm', 0)}</select><p class="field__hint">Chosen from the shape of your file. Change it if it is wrong.</p></div>`}
      <p class="form-error" id="tplError" role="alert" hidden></p><div class="em-actions"><button type="submit" class="btn btn--primary">${t ? 'Upload new version' : 'Upload template'}</button></div></form>`);
    const form = byId('tplForm'); const checks = {}; const error = byId('tplError');
    SIDES.forEach(side => form.elements[side].addEventListener('change', async (e) => {
      const f = e.target.files[0]; const note = form.querySelector(`[data-note="${side}"]`);
      checks[side] = f ? await inspect(f) : null;
      const c = checks[side];
      note.textContent = c ? c.error || c.text : ''; note.className = c && (c.error || c.warn) ? 'field__error' : 'field__hint';
      if (c && !c.error && byId('tpl_bleed')) byId('tpl_bleed').value = c.bleed;
    }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const files = SIDES.filter(s => form.elements[s].files[0]); const bad = files.map(s => checks[s]).find(c => c && c.error);
      const msg = !t && form.elements.name.value.trim().length < 2 ? 'Enter a template name.' : !files.length ? 'Choose the front or the back design.' : bad ? bad.error : '';
      error.textContent = msg; error.hidden = !msg;
      if (msg) return;
      const body = new FormData(form);
      SIDES.filter(s => !files.includes(s)).forEach(s => body.delete(s));
      if (!t) body.append('layout', JSON.stringify({ ...defaultLayout(true), artwork_bleed: Number(byId('tpl_bleed').value) }));
      const b = form.querySelector('[type=submit]'); setLoading(b, true, 'Uploading…');
      try {
        const d = await api(`${BASE}/templates${t ? `/${t.id}/versions` : ''}`, { method: 'POST', body });
        toast(t ? `Version ${d.version} is now in use.` : 'Template uploaded. Now place the items on it.', 'success');
        closeDialog(modal); await load();
        if (!t) openEditor(d.template.id);
      } catch (err) { error.textContent = err.message; error.hidden = false; setLoading(b, false); }
    });
  }
  function detailsForm(t) {
    openForm({
      title: `Edit ${t.name}`,
      fields: [
        { name: 'name', label: 'Template name', required: true, maxlength: 100 }, { name: 'description', label: 'Notes', maxlength: 300 },
        { name: 'category_ids', label: 'Use for these ID categories', type: 'checks', options: data.categories.map(c => ({ value: c.id, label: c.template_id && c.template_id !== t.id ? `${c.name} (now uses ${(data.templates.find(x => x.id === c.template_id) || {}).name})` : c.name })), hint: 'Categories without their own template use the default one.' },
        { name: 'is_active', label: 'Template is on', type: 'switch', hint: 'A template that is off is not used by any category.' }
      ],
      initial: { ...t, category_ids: data.categories.filter(c => c.template_id === t.id).map(c => c.id) },
      onSubmit: async (v) => { await api(`${BASE}/templates/${t.id}`, { method: 'PUT', body: json(v) }); load(); }
    });
  }
  async function versionsDialog(t) {
    openModal(`Versions of ${t.name}`, skeleton);
    try {
      const d = await api(`${BASE}/templates/${t.id}`);
      modalBody.innerHTML = `<ul class="idv-log tpl-versions">${d.versions.map(v => `<li>${SIDES.map(s => (v[`has_${s}`] ? `<img src="${BASE}/template-artwork/${v.id}/${s}" alt="${s === 'front' ? 'Front' : 'Back'} of version ${v.version}" loading="lazy">` : '')).join('')}
        <strong>Version ${v.version}</strong><span>${esc(v.created_by)} · ${new Date(v.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span>${v.id === d.template.current_version_id ? '<span class="pill pill--green">In use</span>' : btn('restore', 'Use this version', t.id, 'ghost', `data-version="${v.id}"`)}</li>`).join('')}</ul>`;
    } catch (err) { modalBody.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
  }

  // ---------- Position editor ----------
  async function openEditor(id) {
    const t = data.templates.find(x => x.id === id);
    if (!t || !t.current) return;
    root.innerHTML = skeleton;
    const category = data.categories.find(c => c.template_id === t.id) || null;
    ed = { t, side: t.current.has_front ? 'front' : 'back', key: null, dirty: false, guides: true, layout: cleanLayout(JSON.parse(JSON.stringify(t.current.layout)), true), d: null };
    try { ed.d = await sample(t, category); } catch (err) { root.innerHTML = `<div class="card em-notice"><p>${esc(err.message)}</p>${btn('list', 'Back to templates')}</div>`; return; }
    ed.d.layout = ed.layout;
    root.innerHTML = `<div class="tpl-bar"><div><h2>${esc(t.name)}</h2><p class="em-muted">Version ${t.current.version}, shown with sample details</p></div><div class="em-actions">${btn('list', 'Back to templates')}${btn('reset', 'Start positions again')}${btn('save', 'Save positions', '', 'primary')}</div></div>
      <div class="tpl-editor"><div class="tpl-canvas"><div class="tpl-canvas__bar"><div class="segmented" role="group" aria-label="Side">${SIDES.map(s => `<button type="button" data-tpl-side="${s}">${s === 'front' ? 'Front' : 'Back'}</button>`).join('')}</div>
          <label class="em-check"><input type="checkbox" id="tplGuides" checked> <span>Show guides</span></label></div>
        <div class="tpl-stage" id="tplStage"><canvas id="tplCanvas" aria-hidden="true"></canvas><div class="tpl-guides" id="tplGuideLayer" aria-hidden="true"></div><div id="tplBoxes"></div></div>
        <p class="em-muted">Drag an item to move it and its corner to resize it. With the keyboard: arrow keys move 0.5 mm, Shift and arrow keys resize.</p><div id="tplWarnings" role="status"></div></div>
        <div class="tpl-panel"><section class="card" id="tplProps"></section><section class="card"><h3>Items on this side</h3><div class="tpl-items" id="tplItems"></div></section><section class="card" id="tplAttach"></section></div></div>`;
    byId('tplGuides').addEventListener('change', (e) => { ed.guides = e.target.checked; draw(); });
    attachPanel(); showSide(ed.side);
  }
  const items = () => ed.layout[ed.side];
  function showSide(side) {
    ed.side = side; ed.key = Object.keys(items()).find(k => items()[k].on) || null;
    root.querySelectorAll('[data-tpl-side]').forEach((b) => { const on = b.dataset.tplSide === side; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on)); });
    refresh();
  }
  const refresh = () => { itemList(); props(); draw(); };
  function changed(full) { ed.dirty = true; if (full) refresh(); else draw(); }
  const pct = (v, total) => `${(v / total * 100).toFixed(3)}%`;
  const place = (el, e) => { Object.assign(el.style, { left: pct(e.x, CARD.w), top: pct(e.y, CARD.h), width: pct(e.w, CARD.w), height: pct(e.h, CARD.h) }); };

  let frame = 0;
  function draw() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const canvas = byId('tplCanvas');
      if (!canvas || !ed) return;
      const c = render(ed.d, ed.side, { dpi: 220, slot: true });
      canvas.width = c.width; canvas.height = c.height; canvas.getContext('2d').drawImage(c, 0, 0);
      const zone = attachmentZone(ed.layout); const layer = byId('tplGuideLayer');
      layer.innerHTML = ed.guides ? `<i class="tpl-safe"></i>${zone && zone.sides.includes(ed.side) ? '<i class="tpl-zone"></i>' : ''}` : '';
      if (ed.guides) { place(layer.querySelector('.tpl-safe'), { x: CARD.safe, y: CARD.safe, w: CARD.w - CARD.safe * 2, h: CARD.h - CARD.safe * 2 }); if (layer.querySelector('.tpl-zone')) place(layer.querySelector('.tpl-zone'), zone); }
      const boxes = byId('tplBoxes'); const on = Object.keys(items()).filter(k => items()[k].on);
      if (Array.from(boxes.children).map(b => b.dataset.key).join() !== on.join()) boxes.innerHTML = on.map(k => `<div class="tpl-box" data-key="${k}" tabindex="0" role="button" aria-label="${esc(ITEMS[k][0])}"><span>${esc(ITEMS[k][0])}</span><i></i></div>`).join('');
      boxes.querySelectorAll('.tpl-box').forEach((b) => { place(b, items()[b.dataset.key]); b.classList.toggle('is-active', b.dataset.key === ed.key); });
      const bad = blocked(ed.layout); const near = nearEdge(ed.layout); const list = (a) => a.map(x => `${x.label} (${x.side})`).join(', ');
      const qr = SIDES.some(s => ed.layout[s].qr && ed.layout[s].qr.on);
      byId('tplWarnings').innerHTML = [bad.length && `<p class="form-error">${esc(list(bad))}: inside the ${esc(ATTACHMENTS[ed.layout.attachment.type].toLowerCase())} area. Move out of the red zone before saving.</p>`,
        near.length && `<p class="tpl-note">Closer than ${CARD.safe} mm to the edge, so it may be cut off: ${esc(list(near))}.</p>`, !qr && '<p class="form-error">There is no QR code on either side, so the card cannot be scanned.</p>'].filter(Boolean).join('');
    });
  }
  function itemList() {
    byId('tplItems').innerHTML = Object.entries(ITEMS).map(([k, [label]]) => `<div class="tpl-item ${k === ed.key ? 'is-active' : ''}"><label class="em-check"><input type="checkbox" data-tpl-on="${k}" ${items()[k] && items()[k].on ? 'checked' : ''}> <span>${esc(label)}</span></label>${items()[k] && items()[k].on ? `<button type="button" class="idv-link" data-tpl-pick="${k}">Edit</button>` : ''}</div>`).join('');
  }
  function props() {
    const box = byId('tplProps'); const e = ed.key && items()[ed.key];
    if (!e || !e.on) { box.innerHTML = '<h3>Selected item</h3><p class="em-muted">Choose an item on the card or in the list.</p>'; return; }
    const n = (k, label, step = 0.5, unit = 'mm') => `<div class="field"><label for="tp_${k}">${label} (${unit})</label><input type="number" id="tp_${k}" data-tpl-prop="${k}" value="${e[k]}" step="${step}"></div>`;
    const sel = (k, label, list) => `<div class="field"><label for="tp_${k}">${label}</label><select id="tp_${k}" data-tpl-prop="${k}">${list.map(([v, l]) => opt(v, l, e[k])).join('')}</select></div>`;
    box.innerHTML = `<h3>${esc(ITEMS[ed.key][0])}</h3><div class="tpl-fields">${n('x', 'From left')}${n('y', 'From top')}${n('w', 'Width')}${ed.key === 'qr' ? '' : n('h', 'Height')}
      ${ITEMS[ed.key][1] === 'text' ? `${n('size', 'Text size', 0.5, 'pt')}${n('lines', 'Lines', 1, 'most')}${sel('font', 'Font', FONTS.map(f => [f, f]))}${sel('weight', 'Weight', [[400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold']])}${sel('align', 'Alignment', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']])}
        <div class="field"><label for="tp_color">Colour</label><input type="color" id="tp_color" data-tpl-prop="color" value="${e.color}"></div><div class="field"><label for="tp_label">Label before it</label><input id="tp_label" data-tpl-prop="label" maxlength="40" value="${esc(e.label)}"></div>
        <label class="em-check"><input type="checkbox" data-tpl-prop="upper" ${e.upper ? 'checked' : ''}> <span>Capital letters</span></label>` : ''}</div>
      <div class="em-actions">${btn('centre', 'Centre on the card')}</div>${ed.key === 'qr' ? `<p class="em-muted">At least ${QR_MIN} mm, so phones can scan it. Keep it on a plain, light area.</p>` : ''}`;
  }
  function attachPanel() {
    const a = ed.layout.attachment;
    const n = (k, label) => `<div class="field"><label for="ta_${k}">${label} (mm)</label><input type="number" step="0.5" id="ta_${k}" data-tpl-attach="${k}" value="${a[k]}"></div>`;
    byId('tplAttach').innerHTML = `<h3>Lanyard, clip or pin</h3><div class="tpl-fields"><div class="field"><label for="ta_type">Attachment</label><select id="ta_type" data-tpl-attach="type">${Object.entries(ATTACHMENTS).map(([k, l]) => opt(k, l, a.type)).join('')}</select></div>
      ${a.type === 'none' ? '' : `${n('w', 'Width')}${n('h', 'Height')}${n('top', 'From top')}${n('margin', 'Space around it')}`}
      <div class="field"><label for="ta_bleed">Artwork size</label><select id="ta_bleed" data-tpl-bleed>${opt(0, 'Finished size', ed.layout.artwork_bleed)}${opt(CARD.bleed, 'Includes 3 mm bleed', ed.layout.artwork_bleed)}</select></div></div>
      <p class="em-muted">Nothing important can be placed in this area. The slot is shown on screen only; it is punched after printing.</p>`;
  }
  /** Runs every change through the same rules the server uses, keeping the object the drawing uses. */
  function tidy() { const clean = cleanLayout(ed.layout, true); Object.assign(ed.layout, clean); ed.d.layout = ed.layout; }
  const snap = (v) => Math.round(v * 4) / 4;
  function moveTo(e, x, y) {
    e.x = Math.min(CARD.w - e.w, Math.max(0, snap(x))); e.y = Math.min(CARD.h - e.h, Math.max(0, snap(y)));
    if (Math.abs(e.x + e.w / 2 - CARD.w / 2) < 0.6) e.x = Math.round((CARD.w - e.w) * 50) / 100; // settles on the centre line
  }
  function resize(e, key, w, h) {
    const min = key === 'qr' ? QR_MIN : 2;
    e.w = Math.min(CARD.w - e.x, Math.max(min, snap(w))); e.h = Math.min(CARD.h - e.y, Math.max(min, snap(h)));
    if (key === 'qr') { e.w = Math.min(Math.max(e.w, e.h), CARD.w - e.x, CARD.h - e.y); e.h = e.w; }
  }
  root.addEventListener('pointerdown', (ev) => {
    const box = ev.target.closest('.tpl-box');
    if (!box || !ed || ev.button) return;
    ev.preventDefault(); box.focus({ preventScroll: true });
    if (ed.key !== box.dataset.key) { ed.key = box.dataset.key; refresh(); }
    const e = items()[ed.key]; const start = { ...e, px: ev.clientX, py: ev.clientY }; const mm = CARD.w / byId('tplStage').clientWidth; const sizing = ev.target.tagName === 'I';
    box.setPointerCapture(ev.pointerId);
    const move = (m) => { const dx = (m.clientX - start.px) * mm; const dy = (m.clientY - start.py) * mm; if (sizing) resize(e, ed.key, start.w + dx, start.h + dy); else moveTo(e, start.x + dx, start.y + dy); changed(); };
    const up = () => { box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up); box.removeEventListener('pointercancel', up); props(); };
    box.addEventListener('pointermove', move); box.addEventListener('pointerup', up); box.addEventListener('pointercancel', up);
  });
  root.addEventListener('focusin', (ev) => { const box = ev.target.closest('.tpl-box'); if (box && ed && ed.key !== box.dataset.key) { ed.key = box.dataset.key; refresh(); } });
  root.addEventListener('keydown', (ev) => {
    const box = ev.target.closest('.tpl-box'); const d = { ArrowLeft: [-0.5, 0], ArrowRight: [0.5, 0], ArrowUp: [0, -0.5], ArrowDown: [0, 0.5] }[ev.key];
    if (!box || !ed || !d) return;
    ev.preventDefault();
    const e = items()[box.dataset.key];
    if (ev.shiftKey) resize(e, box.dataset.key, e.w + d[0], e.h + d[1]);
    else { e.x = Math.min(CARD.w - e.w, Math.max(0, e.x + d[0])); e.y = Math.min(CARD.h - e.h, Math.max(0, e.y + d[1])); }
    changed(); props();
  });
  root.addEventListener('change', (ev) => {
    if (!ed) return;
    const t = ev.target; const on = t.dataset.tplOn; const prop = t.dataset.tplProp; const attach = t.dataset.tplAttach;
    if (on) {
      const known = defaultLayout(true); const spare = known[ed.side][on] || known.front[on] || known.back[on];
      if (!items()[on]) items()[on] = spare ? { ...spare } : { on: true, x: 14, y: 40, w: 26, h: ITEMS[on][1] === 'text' ? 4 : 10, size: 7 };
      items()[on].on = t.checked; tidy();
      ed.key = t.checked ? on : Object.keys(items()).find(k => items()[k].on) || null; changed(true);
    } else if (prop) { items()[ed.key][prop] = t.type === 'checkbox' ? t.checked : t.value; if (prop === 'w' && ed.key === 'qr') items().qr.h = t.value; tidy(); changed(); props(); } else if (attach) { ed.layout.attachment[attach] = t.value; tidy(); changed(); attachPanel(); } else if (t.hasAttribute('data-tpl-bleed')) { ed.layout.artwork_bleed = Number(t.value); tidy(); changed(); }
  });

  // ---------- Events ----------
  async function act(name, b) {
    const { id } = b.dataset; const t = data && data.templates.find(x => x.id === id);
    if (name === 'new') return uploadForm(null);
    if (name === 'replace') return uploadForm(t);
    if (name === 'details') return detailsForm(t);
    if (name === 'versions') return versionsDialog(t);
    if (name === 'edit') return openEditor(id);
    if (name === 'centre') { const e = items()[ed.key]; e.x = Math.round((CARD.w - e.w) * 50) / 100; changed(); return props(); }
    if (name === 'list') {
      if (ed && ed.dirty && !await confirmDialog({ title: 'Leave without saving?', text: 'The positions you changed will be lost.', ok: 'Leave without saving' })) return undefined;
      ed = null; return load();
    }
    if (name === 'reset') {
      if (!await confirmDialog({ title: 'Start the positions again?', text: 'Both sides go back to the starting positions. Nothing is saved until you press Save positions.', ok: 'Start again' })) return undefined;
      Object.assign(ed.layout, defaultLayout(true), { artwork_bleed: ed.layout.artwork_bleed }); attachPanel(); ed.dirty = true; return showSide(ed.side);
    }
    setLoading(b, true, 'Saving…');
    try {
      if (name === 'save') {
        await api(`${BASE}/templates/${ed.t.id}/layout`, { method: 'PUT', body: json({ version_id: ed.t.current.id, layout: ed.layout }) });
        ed.dirty = false; toast('Positions saved. New downloads use them.', 'success'); setLoading(b, false); return undefined;
      }
      if (name === 'default') { await api(`${BASE}/templates/${id}/default`, { method: 'POST' }); toast(`${t.name} is now the default design.`, 'success'); }
      if (name === 'restore') { await api(`${BASE}/templates/${id}/restore`, { method: 'POST', body: json({ version_id: b.dataset.version }) }); toast('That version is now in use.', 'success'); closeDialog(modal); }
      load();
    } catch (err) { toast(err.message, 'error', 9000); setLoading(b, false); }
    return undefined;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpl-act]');
    if (b) { act(b.dataset.tplAct, b); return; }
    const side = e.target.closest('[data-tpl-side]'); if (side && ed) showSide(side.dataset.tplSide);
    const pick = e.target.closest('[data-tpl-pick]'); if (pick && ed) { ed.key = pick.dataset.tplPick; refresh(); }
  });
  window.addEventListener('beforeunload', (e) => { if (ed && ed.dirty) e.preventDefault(); });
  /** True when it is fine to leave the editor; asks first if positions are unsaved. */
  async function mayLeave() {
    if (!ed || !ed.dirty || !byId('tplStage')) return true;
    if (!await confirmDialog({ title: 'Leave without saving?', text: 'The positions you changed will be lost.', ok: 'Leave without saving' })) return false;
    ed = null; return true;
  }
  window.CardTemplates = { load, mayLeave };
})();
