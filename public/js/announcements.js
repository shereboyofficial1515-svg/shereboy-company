// public/js/announcements.js
// Shows the special-occasion announcements chosen in the dashboard. The server decides what
// is live now; this file only draws it. It also draws the dashboard's live preview.
(function () {
  'use strict';
  var root = document.documentElement;
  var main = document.getElementById('main');
  // The private result page of a verification shows nothing but the result
  if (!main || document.querySelector('.verify-page--result')) return;
  var previewing = new URLSearchParams(location.search).has('announcement_preview') && window.parent !== window;
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var KEY = 'shereboy_announcements_closed';
  var shown = [];
  var timer = 0;

  function closed() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function remember(a) {
    try { var all = closed(); all[a.id] = a.updated_at; localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-30)))); } catch (e) { /* private browsing */ }
  }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function safe(url) { return /^https:\/\//i.test(url || '') || /^\/(?!\/)/.test(url || '') ? url : ''; }
  var ICONS = { close: 'M6 6l12 12M18 6L6 18', pause: 'M9 6v12M15 6v12', play: 'M8 5.5l10 6.5-10 6.5z' };
  function button(kind, label) {
    var b = el('button', 'ann__btn'); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label;
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICONS[kind] + '" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return b;
  }
  function words(a) { var t = el('span', 'ann__text'); t.append(el('strong', '', a.title), ' ', el('span', '', a.message)); return t; }

  function build(a, still) {
    var move = still || calm.matches ? 'static' : a.animation;
    var box = el('aside', 'ann ann--' + a.position + ' ann--' + move);
    box.setAttribute('aria-label', a.occasion || 'Announcement');
    box.style.setProperty('--ann-bg', a.background_color); box.style.setProperty('--ann-text', a.text_color); box.style.setProperty('--ann-accent', a.accent_color);
    if (move === 'festive') {
      var sparkle = el('span', 'ann__festive'); sparkle.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < 14; i += 1) { var s = el('i'); s.style.left = ((i * 37 + 5) % 100) + '%'; s.style.top = ((i * 53 + 12) % 90) + '%'; s.style.animationDelay = -((i * 0.7) % 4) + 's'; sparkle.append(s); }
      box.append(sparkle);
    }
    var inner = el('div', 'ann__inner');
    if (safe(a.image_url)) { var img = el('img', 'ann__img'); img.alt = ''; img.addEventListener('error', function () { img.remove(); }); img.src = a.image_url; inner.append(img); }
    var view = el('div', 'ann__view'); view.append(words(a));
    if (move === 'scroll') {
      var track = el('div', 'ann__track'); track.append(view.firstChild);
      // Copies make the movement continuous. Screen readers hear the message once.
      for (var c = 0; c < 3; c += 1) { var copy = words(a); copy.setAttribute('aria-hidden', 'true'); track.append(copy); }
      view.append(track);
    }
    inner.append(view);
    if (safe(a.link_url)) { var link = el('a', 'ann__link', a.link_label || 'Learn more'); link.href = a.link_url; if (/^https:/i.test(a.link_url)) { link.target = '_blank'; link.rel = 'noopener'; } inner.append(link); }
    var tools = el('div', 'ann__tools');
    if (move !== 'static') {
      var pause = button('pause', 'Pause the movement');
      pause.addEventListener('click', function () {
        var on = box.classList.toggle('is-paused'); var next = button(on ? 'play' : 'pause', on ? 'Continue the movement' : 'Pause the movement');
        pause.innerHTML = next.innerHTML; pause.setAttribute('aria-label', next.title); pause.title = next.title;
      });
      tools.append(pause);
    }
    if (a.dismissible) {
      var x = button('close', 'Close this announcement');
      x.addEventListener('click', function () { if (!previewing) remember(a); shown = shown.filter(function (s) { return s.box !== box; }); box.remove(); measure(); });
      tools.append(x);
    }
    if (tools.children.length) inner.append(tools);
    box.append(inner);
    return box;
  }

  function put(a, box) {
    if (a.position === 'top_bar') document.body.insertBefore(box, document.getElementById('nav'));
    else if (a.position === 'hero') { var hero = document.querySelector('.hero__copy'); if (!hero) return false; hero.prepend(box); } else if (a.position === 'floating') document.body.append(box);
    else { var first = main.querySelector(':scope > section, :scope > article, :scope > div'); if (first) first.after(box); else main.prepend(box); }
    if (a.animation === 'scroll') {
      var one = box.querySelector('.ann__track > .ann__text');
      // The same reading speed whatever the length of the message
      if (one) { var w = one.getBoundingClientRect().width; var room = box.querySelector('.ann__view').clientWidth; one.parentNode.style.setProperty('--ann-step', Math.max(w, room) + 'px'); one.parentNode.style.setProperty('--ann-time', Math.max(12, Math.max(w, room) / 60) + 's'); }
    }
    return true;
  }

  // The top bar scrolls away with the page; the fixed menu sits below it until then
  var bar = null; var height = 0;
  var watch = 'ResizeObserver' in window ? new ResizeObserver(measure) : null;
  function onScroll() { root.style.setProperty('--ann-gap', Math.max(0, height - window.scrollY) + 'px'); }
  function measure() {
    var now = document.querySelector('.ann--top_bar');
    if (now !== bar) { if (watch) { if (bar) watch.unobserve(bar); if (now) watch.observe(now); } bar = now; }
    height = bar ? bar.offsetHeight : 0;
    root.classList.toggle('has-ann-bar', !!bar); root.style.setProperty('--ann-h', height + 'px'); onScroll();
  }
  window.addEventListener('scroll', onScroll, { passive: true });

  function show(list, still) {
    var same = list.map(function (a) { return a.id + a.updated_at; }).join() === shown.map(function (s) { return s.key; }).join();
    if (same && !previewing) return;
    shown.forEach(function (s) { s.box.remove(); });
    shown = [];
    list.forEach(function (a) { var box = build(a, still); if (put(a, box)) shown.push({ key: a.id + a.updated_at, box: box }); });
    measure();
  }

  var due = 0;
  function load() {
    fetch('/api/announcements?page=' + (location.pathname === '/' ? 'home' : 'other'), { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return;
      var hidden = closed();
      show(d.announcements.filter(function (a) { return !(a.dismissible && hidden[a.id] === a.updated_at); }));
      // An open page changes by itself when an announcement starts or ends
      clearTimeout(timer); due = d.next_change_at ? Date.parse(d.next_change_at) + 1000 : 0;
      if (due) timer = setTimeout(load, Math.min(Math.max(due - Date.now(), 5000), 6 * 3600 * 1000));
    }).catch(function () { /* no announcement is better than an error */ });
  }

  if (previewing) {
    var last = null;
    window.addEventListener('message', function (e) {
      if (e.source !== window.parent || e.origin !== location.origin || !e.data || e.data.type !== 'announcement-preview') return;
      last = e.data; show([last.announcement], last.still);
      var box = shown[0] && shown[0].box; if (box && last.scroll) {
        // scrollIntoView would scroll the dashboard around the preview as well
        var top = last.announcement.position === 'strip' ? box.getBoundingClientRect().top + window.scrollY - (window.innerHeight - box.offsetHeight) / 2 : 0;
        window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
      }
    });
    window.addEventListener('resize', function () { if (last) show([last.announcement], last.still); });
    window.parent.postMessage({ type: 'announcement-preview-ready' }, location.origin);
    return;
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && due && Date.now() > due) load(); });
  if (calm.addEventListener) calm.addEventListener('change', function () { shown.forEach(function (s) { s.key = ''; }); load(); });
  load();
})();
