// server/announcements.js
// Which special-occasion announcements a page shows right now. Nothing has to be switched
// on or off by hand: the start and end moments decide, each time the website asks.
const supabase = require('./database');
const { isMissingTableError } = require('./dbCompat');

const POSITIONS = ['top_bar', 'hero', 'floating', 'strip'];
const ANIMATIONS = ['scroll', 'slide', 'fade', 'float', 'festive', 'static'];
const SCOPES = ['home', 'site'];
const DEFAULT_SETTINGS = { enabled: true, max_visible: 2, default_timezone: 'Africa/Lagos' };
const PUBLIC_FIELDS = ['id', 'title', 'message', 'occasion', 'image_url', 'link_url', 'link_label', 'text_color', 'background_color', 'accent_color', 'animation', 'position', 'dismissible', 'ends_at', 'updated_at'];

/** draft (not published), scheduled, live or ended. */
function stateOf(a, now = Date.now()) {
  if (Date.parse(a.ends_at) <= now) return 'ended';
  if (!a.published) return 'draft';
  return Date.parse(a.starts_at) > now ? 'scheduled' : 'live';
}

/**
 * Display rules: one announcement per position, at most `max_visible` on a page. The highest
 * priority number wins; between equals, the one that started most recently.
 */
function pickAnnouncements(rows, { home, now = Date.now(), settings = DEFAULT_SETTINGS }) {
  if (!settings.enabled) return { announcements: [], next_change_at: null };
  const wanted = rows.filter(a => a.published && (home || (a.scope === 'site' && a.position !== 'hero')));
  const live = wanted.filter(a => stateOf(a, now) === 'live')
    .sort((a, b) => b.priority - a.priority || Date.parse(b.starts_at) - Date.parse(a.starts_at) || String(a.id).localeCompare(String(b.id)));
  const shown = [];
  for (const a of live) if (shown.length < settings.max_visible && !shown.some(s => s.position === a.position)) shown.push(a);
  // Pages that stay open ask again at this moment
  const changes = wanted.flatMap(a => [Date.parse(a.starts_at), Date.parse(a.ends_at)]).filter(t => t > now);
  return { announcements: shown, next_change_at: changes.length ? new Date(Math.min(...changes)).toISOString() : null };
}

// ---------- Time zones ----------
const isTimezone = (tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return typeof tz === 'string' && tz.length < 60; } catch { return false; } };
function wallClock(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/** "2026-12-25T00:00" on the clocks of `tz` as an exact moment, or null when it is not a real date. */
function zonedToUtc(local, tz) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(local))) return null;
  const asUtc = Date.parse(`${local}:00Z`);
  if (Number.isNaN(asUtc) || new Date(asUtc).toISOString().slice(0, 16) !== local) return null;
  const offset = (ms) => Date.parse(`${wallClock(ms, tz)}:00Z`) - Math.floor(ms / 60000) * 60000;
  // The offset is taken twice because it can differ on either side of a clock change
  const first = asUtc - offset(asUtc);
  return new Date(asUtc - offset(first)).toISOString();
}

// ---------- Reading, with a short cache so that visitors do not query the database each time ----------
const CACHE_MS = 30 * 1000;
let cache = null;
let version = 0;
function forget() { cache = null; version += 1; }
async function load() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  const mine = version;
  const [rows, settings] = await Promise.all([
    supabase.from('special_announcements').select('*').eq('published', true).gt('ends_at', new Date().toISOString()).order('priority', { ascending: false }).limit(100),
    supabase.from('announcement_settings').select('enabled, max_visible, default_timezone').eq('id', 1).maybeSingle()
  ]);
  const error = rows.error || settings.error;
  if (error && !isMissingTableError(error)) throw error;
  const fresh = { at: Date.now(), rows: error ? [] : rows.data, settings: (!error && settings.data) || DEFAULT_SETTINGS };
  if (mine === version) cache = fresh; // not when something was saved in the meantime
  return fresh;
}
async function current(home) {
  const { rows, settings } = await load();
  const out = pickAnnouncements(rows, { home, settings });
  return { ...out, announcements: out.announcements.map(a => Object.fromEntries(PUBLIC_FIELDS.map(k => [k, a[k]]))) };
}

module.exports = { POSITIONS, ANIMATIONS, SCOPES, DEFAULT_SETTINGS, stateOf, pickAnnouncements, isTimezone, wallClock, zonedToUtc, current, forget };
