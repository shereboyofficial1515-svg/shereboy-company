// public/admin/announcements.js
// Special Occasion & Announcement Manager: list, editor with a live preview, and settings.
(function () {
  'use strict';
  const { api, json, esc, toast, confirmDialog, openForm, fieldHtml, wireUpload, setLoading, icon, isAdmin } = window.AdminKit;
  const BASE = '/api/announcements';
  const byId = (id) => document.getElementById(id);
  const root = byId('announcementCenter');
  const STATES = { draft: ['grey', 'Not published'], scheduled: ['blue', 'Scheduled'], live: ['green', 'Showing now'], ended: ['grey', 'Ended'] };
  const ANIMATIONS = { scroll: 'Smooth scrolling', slide: 'Sliding text', fade: 'Fade in and out', float: 'Gentle floating', festive: 'Animated festive banner', static: 'Static, no movement' };
  const POSITIONS = { top_bar: 'Top announcement bar', hero: 'Homepage hero', floating: 'Floating banner', strip: 'Promotional strip across the page' };
  // Starting suggestions only: every word and colour can be changed before publishing
  const PRESETS = {
    'Merry Christmas': ['Merry Christmas', 'Wishing you and your family peace, joy and a wonderful Christmas from all of us at SHEREBOY TECH LTD.', 'festive', '#7f1d1d', '#ffffff', '#facc15'],
    'Happy New Year': ['Happy New Year', 'Thank you for being part of our journey. We look forward to building great things with you this year.', 'festive', '#000000', '#ffffff', '#facc15'],
    'Happy Easter': ['Happy Easter', 'Wishing you a season of hope, renewal and joy.', 'float', '#f0f9ff', '#0c4a6e', '#0ea5e9'],
    'Happy Valentine\'s Day': ['Happy Valentine\'s Day', 'With appreciation to our clients, partners and friends.', 'float', '#9f1239', '#ffffff', '#fda4af'],
    'Independence Day': ['Happy Independence Day', 'Celebrating Nigeria today, and the people building its future.', 'slide', '#14532d', '#ffffff', '#ffffff'],
    'Company Anniversary': ['Our anniversary', 'Thank you to every client and partner who has been part of our story.', 'festive', '#000000', '#ffffff', '#0ea5e9'],
    'New Product Launch': ['New product', '', 'slide', '#000000', '#ffffff', '#0ea5e9'],
    'Special Company Announcement': ['', '', 'static', '#000000', '#ffffff', '#0ea5e9'],
    'Important Public Notice': ['Important notice', '', 'static', '#ffffff', '#000000', '#0ea5e9']
  };
  const pill = ([tone, text]) => `<span class="pill pill--${tone}">${esc(text)}</span>`;
  const local = (v) => new Date(`${v}:00Z`).toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });
  const place = (tz) => tz.split('/').pop().replace(/_/g, ' ');
  const tool = (act, ic, label, id, cls = '') => `<button type="button" class="icon-btn icon-btn--sm ${cls}" data-an-act="${act}" data-id="${esc(id)}" aria-label="${esc(label)}" title="${esc(label)}">${icon(ic)}</button>`;
  const zones = () => { let z = ['Africa/Lagos', 'UTC']; try { z = Intl.supportedValuesOf('timeZone').concat('UTC'); } catch { /* older browser */ } return [...new Set(['Africa/Lagos', ...z])]; };
  let data = null; let editing = null;

  async function load() {
    if (editing && editing.dirty && byId('anForm')) return; // unsaved work stays open
    editing = null;
    root.innerHTML = '<div class="card"><span class="skeleton"></span><br><span class="skeleton"></span></div>';
    try { data = await api(`${BASE}/admin/all`); } catch (err) { root.innerHTML = `<div class="card em-notice"><p>${esc(err.message)}</p><button type="button" class="btn btn--ghost" data-an-act="reload">Try again</button></div>`; return; }
    const s = data.settings;
    const order = { live: 0, scheduled: 1, draft: 2, ended: 3 };
    const list = data.announcements.slice().sort((a, b) => order[a.state] - order[b.state] || b.priority - a.priority || Date.parse(a.starts_at) - Date.parse(b.starts_at));
    root.innerHTML = `<div class="notice ${s.enabled ? '' : 'notice--warn'}">${icon(s.enabled ? 'megaphone' : 'warning')}<div><strong>${s.enabled ? 'Announcements are on.' : 'All announcements are switched off.'}</strong> A page shows up to ${s.max_visible}, and only one in each position. When several are due, the highest priority is shown. They start and end by themselves. ${isAdmin() ? '<button type="button" class="idv-link" data-an-act="settings">Change these rules</button>' : ''}</div></div>
      <div class="table-card"><table class="table"><thead><tr><th>Announcement</th><th>Where</th><th>Dates</th><th>Priority</th><th>Status</th><th class="col-actions"><span class="sr-only">Actions</span></th></tr></thead><tbody>${list.length ? list.map(a => `<tr>
        <td class="cell-main"><div class="cat-name"><span class="an-chip" style="background:${esc(a.background_color)};color:${esc(a.text_color)};border-color:${esc(a.accent_color)}">Aa</span><div><strong>${esc(a.title)}</strong><br><small class="em-muted">${esc(a.occasion)} · ${esc(ANIMATIONS[a.animation])}</small></div></div></td>
        <td data-label="Where"><div>${esc(POSITIONS[a.position])}<br><small class="em-muted">${a.scope === 'site' ? 'Entire website' : 'Homepage only'}</small></div></td>
        <td data-label="Dates"><div class="an-dates">${local(a.starts_local)}<br>to ${local(a.ends_local)}<br><small class="em-muted">${esc(place(a.timezone))} time</small></div></td><td data-label="Priority">${a.priority}</td>
        <td data-label="Status"><div class="idv-pills">${a.state === 'live' && !s.enabled ? pill(['amber', 'Switched off']) : a.hidden_by_priority ? pill(['amber', 'Hidden by a higher priority']) : pill(STATES[a.state])}</div></td>
        <td class="col-actions"><div class="row-actions">${tool('edit', 'edit', `Edit ${a.title}`, a.id)}${a.state === 'ended' ? '' : tool('publish', a.published ? 'pause' : 'play', a.published ? `Unpublish ${a.title}` : `Publish ${a.title}`, a.id)}${tool('copy', 'copy', `Copy ${a.title}`, a.id)}${tool('delete', 'trash', `Delete ${a.title}`, a.id, 'icon-btn--danger')}</div></td></tr>`).join('')
    : '<tr><td colspan="6" class="table-empty">No announcements yet. Press New announcement to prepare a festive greeting or a company message.</td></tr>'}</tbody></table></div>`;
  }

  // ---------- Editor ----------
  const FIELDS = (a) => [
    { name: 'occasion', label: 'Occasion or event', type: 'select', required: true, options: Object.keys(PRESETS), hint: 'Type another occasion to add your own. Choosing one suggests a message and colours that you can change.' },
    { name: 'title', label: 'Title', required: true, maxlength: 120 },
    { name: 'message', label: 'Message', type: 'textarea', rows: 3, required: true, maxlength: 500, full: true },
    { name: 'position', label: 'Display position', type: 'select', options: Object.entries(POSITIONS).map(([value, label]) => ({ value, label })) },
    { name: 'scope', label: 'Appears on', type: 'select', options: [{ value: 'site', label: 'Entire website' }, { value: 'home', label: 'Homepage only' }] },
    { name: 'animation', label: 'Animation style', type: 'select', full: true, options: Object.entries(ANIMATIONS).map(([value, label]) => ({ value, label })), hint: 'Visitors who prefer reduced motion always see a version that does not move.' },
    { name: 'background_color', label: 'Background colour', type: 'color' }, { name: 'text_color', label: 'Text colour', type: 'color' }, { name: 'accent_color', label: 'Accent colour', type: 'color' },
    { name: 'image_url', label: 'Banner image (optional)', type: 'image', folder: 'media', full: true },
    { name: 'link_url', label: 'Link (optional)', placeholder: 'https:// or /contact' }, { name: 'link_label', label: 'Link text', maxlength: 40, placeholder: 'Learn more' },
    { name: 'starts_local', label: 'Starts', type: 'datetime-local', required: true }, { name: 'ends_local', label: 'Ends', type: 'datetime-local', required: true },
    { name: 'timezone', label: 'Time zone', type: 'select', options: zones().map(z => ({ value: z, label: z.replace(/_/g, ' ') })), hint: 'The dates above are read on the clocks of this place.' },
    { name: 'priority', label: 'Priority', type: 'select', options: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n => ({ value: String(n), label: n === 10 ? '10, most important' : n === 1 ? '1, least important' : String(n) })) },
    { name: 'dismissible', label: 'Visitors can close it', type: 'switch' },
    { name: 'published', label: 'Published', type: 'switch', hint: a && a.state === 'live' ? 'Turn off to take it down.' : 'It appears by itself between the two dates.' }
  ];
  const get = (n) => byId(`an_${n}`);
  function values() {
    const v = {};
    FIELDS().forEach((f) => { const e = get(f.name); v[f.name] = f.type === 'switch' ? e.checked : e.value.trim(); });
    v.priority = Number(v.priority);
    return v;
  }
  const luminance = (hex) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

  function openEditor(a, isCopy) {
    const now = new Date();
    const stamp = (d) => `${new Intl.DateTimeFormat('en-CA', { timeZone: data.settings.default_timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)}T${new Intl.DateTimeFormat('en-GB', { timeZone: data.settings.default_timezone, hour: '2-digit', minute: '2-digit' }).format(d)}`;
    const start = a || { occasion: 'Special Company Announcement', position: 'top_bar', scope: 'site', animation: 'static', background_color: '#000000', text_color: '#ffffff', accent_color: '#0ea5e9', starts_local: stamp(now), ends_local: stamp(new Date(+now + 7 * 86400000)), timezone: data.settings.default_timezone, priority: 5, dismissible: true, published: false };
    editing = { id: a && !isCopy ? a.id : null, dirty: false, suggested: null, device: 'desktop' };
    const fields = FIELDS(editing.id ? a : null); const init = { ...start, priority: String(start.priority), ...(isCopy ? { published: false } : {}) };
    root.innerHTML = `<div class="tpl-bar"><h2>${editing.id ? 'Edit announcement' : 'New announcement'}</h2><div class="em-actions"><button type="button" class="btn btn--ghost btn--sm" data-an-act="list">Back to announcements</button></div></div>
      <div class="an-editor"><form class="card an-form" id="anForm" novalidate>${fields.map(f => fieldHtml(f, init[f.name] ?? '', 'an')).join('')}<p class="tpl-note full" id="anContrast" hidden></p><p class="form-error full" id="anError" role="alert" hidden></p>
        <div class="em-actions full"><button type="submit" class="btn btn--primary">${editing.id ? 'Save changes' : 'Save announcement'}</button></div></form>
      <section class="card an-preview" aria-label="Live preview"><div class="tpl-canvas__bar"><div class="segmented" role="group" aria-label="Screen size">${[['desktop', 'Desktop'], ['tablet', 'Tablet'], ['mobile', 'Phone']].map(([k, l]) => `<button type="button" data-an-device="${k}">${l}</button>`).join('')}</div>
          <label class="em-check"><input type="checkbox" id="anStill"> <span>Reduced motion version</span></label></div>
        <div class="an-screen" id="anScreen"><iframe id="anFrame" title="Preview of the website with this announcement" src="/?announcement_preview=1"></iframe></div><p class="em-muted">This is your real homepage. Only you can see the preview.</p></section></div>`;
    root.querySelectorAll('.upload').forEach(wireUpload);
    window.Combo.enhance(get('occasion'), { createLabel: 'Use', onCreate: (text) => { const e = get('occasion'); e.append(new Option(text.slice(0, 80), text.slice(0, 80))); e.value = text.slice(0, 80); e._combo.refresh(); changed(); } });
    window.Combo.enhance(get('timezone'));
    get('occasion').addEventListener('change', suggest);
    const form = byId('anForm');
    form.addEventListener('input', changed); form.addEventListener('change', changed);
    // The upload box changes its field from code, which fires no event
    new MutationObserver(changed).observe(form.querySelector('.upload__preview'), { childList: true });
    byId('anStill').addEventListener('change', () => send());
    form.addEventListener('submit', save);
    device('desktop'); rules(); editing.dirty = false;
  }
  /** Fills in a suggestion without ever replacing words the administrator wrote. */
  function suggest() {
    const p = PRESETS[get('occasion').value]; const old = editing.suggested;
    if (!p) return;
    const free = (n, i) => !get(n).value.trim() || (old && get(n).value === old[i]);
    if (free('title', 0)) get('title').value = p[0];
    if (free('message', 1)) get('message').value = p[1];
    if (!editing.id) { get('animation').value = p[2]; get('background_color').value = p[3]; get('text_color').value = p[4]; get('accent_color').value = p[5]; }
    editing.suggested = p; changed();
  }
  function rules() {
    const hero = get('position').value === 'hero';
    // The hero exists on the homepage only. The earlier choice returns with another position.
    if (hero && !get('scope').disabled) { editing.scope = get('scope').value; get('scope').value = 'home'; }
    if (!hero && get('scope').disabled) get('scope').value = editing.scope;
    get('scope').disabled = hero;
    const c = contrast(get('background_color').value, get('text_color').value); const note = byId('anContrast');
    note.hidden = c >= 4.5; note.textContent = `The text is hard to read on this background (contrast ${c.toFixed(1)} to 1; 4.5 or more is recommended).`;
  }
  let timer;
  function changed() { if (!editing) return; editing.dirty = true; rules(); clearTimeout(timer); timer = setTimeout(send, 200); }
  function send(scroll) {
    const frame = byId('anFrame'); if (!frame) return;
    const v = values();
    const position = v.position !== editing.position; editing.position = v.position;
    frame.contentWindow.postMessage({ type: 'announcement-preview', still: byId('anStill').checked, scroll: scroll || position, announcement: { ...v, id: 'preview', updated_at: '', title: v.title || 'Your title', message: v.message || 'Your message appears here.' } }, location.origin);
  }
  window.addEventListener('message', (e) => { const f = byId('anFrame'); if (f && e.source === f.contentWindow && e.origin === location.origin && e.data && e.data.type === 'announcement-preview-ready') send(true); });
  /** Shows the website at the real width of the device, scaled to fit the panel. */
  function device(kind) {
    editing.device = kind;
    root.querySelectorAll('[data-an-device]').forEach((b) => { const on = b.dataset.anDevice === kind; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on)); });
    const [w, h] = { desktop: [1280, 800], tablet: [768, 1000], mobile: [375, 740] }[kind];
    const screen = byId('anScreen'); const k = Math.min(1, screen.clientWidth / w, 620 / h); const f = byId('anFrame');
    Object.assign(f.style, { width: `${w}px`, height: `${h}px`, transform: `scale(${k})`, left: `${Math.max(0, (screen.clientWidth - w * k) / 2)}px` });
    screen.style.height = `${h * k}px`;
    setTimeout(() => send(true), 150);
  }
  window.addEventListener('resize', () => { if (editing && byId('anScreen')) device(editing.device); });

  async function save(e) {
    e.preventDefault();
    const v = values(); const error = byId('anError');
    const bad = [['title', v.title.length < 2, 'Enter the title.'], ['message', v.message.length < 2, 'Enter the message.'], ['starts_local', !v.starts_local, 'Choose when it starts.'], ['ends_local', !v.ends_local, 'Choose when it ends.'], ['ends_local', v.ends_local <= v.starts_local, 'The end must be after the start.']].find(x => x[1]);
    error.hidden = !bad; error.textContent = bad ? bad[2] : '';
    if (bad) { get(bad[0]).focus(); return; }
    if (root.querySelector('.upload.is-uploading')) { toast('Please wait for the upload to finish.', 'info'); return; }
    const b = e.target.querySelector('[type=submit]'); setLoading(b, true);
    try {
      const { announcement: a } = await api(`${BASE}${editing.id ? `/${editing.id}` : ''}`, { method: editing.id ? 'PUT' : 'POST', body: json(v) });
      toast({ live: 'Saved. It is showing on the website now.', scheduled: `Saved. It appears by itself on ${local(a.starts_local)}, ${place(a.timezone)} time.`, draft: 'Saved. Publish it when you are ready.', ended: 'Saved. Its end date has passed.' }[a.state], 'success', 6000);
      editing = null; load();
    } catch (err) { error.textContent = err.message; error.hidden = false; setLoading(b, false); }
  }

  function settingsForm() {
    const s = data.settings;
    openForm({
      title: 'Announcement rules',
      fields: [
        { name: 'max_visible', label: 'Most announcements on one page', type: 'select', options: ['1', '2', '3', '4'], hint: 'There is never more than one in the same position.' },
        { name: 'default_timezone', label: 'Time zone for new announcements', type: 'select', search: true, options: zones().map(z => ({ value: z, label: z.replace(/_/g, ' ') })) },
        { name: 'enabled', label: 'Show announcements on the website', type: 'switch', hint: 'Turn off to hide all of them at once.' }
      ],
      initial: { ...s, max_visible: String(s.max_visible) },
      onSubmit: async (v) => { await api(`${BASE}/admin/settings`, { method: 'PUT', body: json({ ...v, max_visible: Number(v.max_visible) }) }); load(); }
    });
  }
  async function leave() {
    if (editing && editing.dirty && !await confirmDialog({ title: 'Leave without saving?', text: 'Your changes to this announcement will be lost.', ok: 'Leave without saving' })) return false;
    editing = null; return true;
  }
  root.addEventListener('click', async (e) => {
    const d = e.target.closest('[data-an-device]'); if (d) { device(d.dataset.anDevice); return; }
    const b = e.target.closest('[data-an-act]'); if (!b) return;
    const act = b.dataset.anAct; const a = data && data.announcements.find(x => x.id === b.dataset.id);
    if (act === 'reload') load();
    if (act === 'list' && await leave()) load();
    if (act === 'settings') settingsForm();
    if (act === 'edit') openEditor(a);
    if (act === 'copy') openEditor(a, true);
    try {
      if (act === 'publish') {
        if (!a.published && !await confirmDialog({ title: `Publish “${a.title}”?`, text: `It shows on the website from ${local(a.starts_local)} to ${local(a.ends_local)}, ${place(a.timezone)} time.`, ok: 'Publish', tone: 'primary' })) return;
        await api(`${BASE}/${a.id}/publish`, { method: 'POST', body: json({ published: !a.published }) }); toast(a.published ? 'Unpublished. Visitors no longer see it.' : 'Published.', 'success'); load();
      }
      if (act === 'delete' && await confirmDialog({ title: `Delete “${a.title}”?`, text: 'This cannot be undone. Unpublish it instead if you may need it again.' })) { await api(`${BASE}/${a.id}`, { method: 'DELETE' }); toast('Deleted.', 'success'); load(); }
    } catch (err) { toast(err.message, 'error', 7000); }
  });
  byId('newAnnouncementBtn').addEventListener('click', async () => { if (!data) await load(); if (data && await leave()) openEditor(null); });

  window.AnnouncementCenter = { load };
  if (!byId('view-announcements').hidden) load();
})();
