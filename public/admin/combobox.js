// public/admin/combobox.js
// Turns a <select> into a searchable dropdown. The select stays the source of truth (its
// value, its options and its "change" event), so forms keep working the same way.
(function () {
  'use strict';
  let n = 0;
  /**
   * onCreate(text): optional. Offers "Add …" for text that is not in the list; it may
   * return a promise and should add and select the option itself, then call refresh().
   */
  function enhance(select, { onCreate = null, createLabel = 'Add' } = {}) {
    if (select._combo) { select._combo.onCreate = onCreate || select._combo.onCreate; return select._combo; }
    n += 1;
    const id = `combo${n}`;
    const wrap = document.createElement('div');
    wrap.className = 'combo';
    const input = document.createElement('input');
    Object.assign(input, { type: 'text', id, autocomplete: 'off', spellcheck: false });
    [['role', 'combobox'], ['aria-autocomplete', 'list'], ['aria-expanded', 'false'], ['aria-controls', `${id}List`]].forEach(([k, v]) => input.setAttribute(k, v));
    if (select.getAttribute('aria-label')) input.setAttribute('aria-label', select.getAttribute('aria-label'));
    if (select.getAttribute('aria-describedby')) input.setAttribute('aria-describedby', select.getAttribute('aria-describedby'));
    if (select.required) input.setAttribute('aria-required', 'true');
    const list = document.createElement('ul');
    list.className = 'combo__list'; list.id = `${id}List`; list.hidden = true;
    list.setAttribute('role', 'listbox');
    select.before(wrap);
    wrap.append(input, list, select);
    select.hidden = true;
    select.focus = () => input.focus();
    if (select.id) document.querySelectorAll(`label[for="${CSS.escape(select.id)}"]`).forEach((l) => { l.htmlFor = id; });

    const self = { input, onCreate, refresh };
    let items = []; let active = -1;
    const chosen = () => select.options[select.selectedIndex];
    function refresh() {
      const o = chosen();
      input.value = o && o.value ? o.textContent : '';
      input.placeholder = (select.options[0] && !select.options[0].value && select.options[0].textContent) || 'Search…';
      input.disabled = select.disabled;
    }
    function close() { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
    function mark(i) {
      active = i;
      list.querySelectorAll('[role=option]').forEach((el, k) => { el.setAttribute('aria-selected', String(k === i)); if (k === i) { input.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); } });
    }
    function open(term) {
      const q = term.trim().toLowerCase();
      items = []; list.textContent = '';
      let group = null;
      Array.from(select.options).forEach((o) => {
        if (o.disabled || o.hidden) return;
        const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : '';
        if (q && !`${o.textContent} ${g}`.toLowerCase().includes(q)) return;
        if (g !== group && g) { const h = document.createElement('li'); h.className = 'combo__group'; h.setAttribute('role', 'presentation'); h.textContent = g; list.append(h); }
        group = g;
        add(o.textContent, () => { select.value = o.value; refresh(); select.dispatchEvent(new Event('change', { bubbles: true })); }, o.value ? '' : 'combo__none', o === chosen());
      });
      const exact = Array.from(select.options).some(o => o.textContent.trim().toLowerCase() === q);
      if (q && !exact && self.onCreate) add(`${createLabel} “${term.trim()}”`, () => self.onCreate(term.trim()), 'combo__create');
      if (!items.length) { const e = document.createElement('li'); e.className = 'combo__empty'; e.textContent = 'Nothing matches your search.'; list.append(e); }
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mark(q ? 0 : Math.max(0, items.findIndex(i => i.current)));
    }
    function add(text, run, cls, current) {
      const li = document.createElement('li');
      li.setAttribute('role', 'option'); li.id = `${id}o${items.length}`; li.textContent = text; li.className = cls || '';
      if (current) li.classList.add('is-current');
      li.addEventListener('mousedown', (e) => { e.preventDefault(); close(); run(); });
      list.append(li);
      items.push({ run, current });
    }
    input.addEventListener('focus', () => input.select());
    input.addEventListener('click', () => { if (list.hidden) open(''); });
    input.addEventListener('input', () => open(input.value));
    input.addEventListener('blur', () => { close(); refresh(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (list.hidden) return open('');
        if (items.length) mark((active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      } else if (e.key === 'Enter') {
        e.preventDefault(); // choosing an option never submits the form
        if (!list.hidden && items[active]) { const { run } = items[active]; close(); run(); }
      } else if (e.key === 'Escape' && !list.hidden) { e.stopPropagation(); close(); refresh(); }
      return undefined;
    });
    select._combo = self;
    refresh();
    return self;
  }
  window.Combo = { enhance };
})();
