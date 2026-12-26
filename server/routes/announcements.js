// server/routes/announcements.js
// Special Occasion & Announcement Manager. The first route is public and returns only what
// visitors see; everything else needs a signed-in administrator or editor (website content).
const express = require('express');
const router = express.Router();
const supabase = require('../database');
const { requireAuth, requireRole } = require('../auth');
const { logActivity } = require('../activityLog');
const { sanitizeString, sanitizeUrl } = require('../middleware/security');
const { isMissingTableError } = require('../dbCompat');
const errorLog = require('../errorLog');
const { POSITIONS, ANIMATIONS, SCOPES, DEFAULT_SETTINGS, stateOf, isTimezone, wallClock, zonedToUtc, current, forget } = require('../announcements');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const MIGRATION = { error: 'Announcements need the latest database update. Run database/migrations/2026-12-26-corporate-id-management.sql.', code: 'MIGRATION_REQUIRED' };
const fail = (status, message) => Object.assign(new Error(message), { status });
const must = ({ data, error }) => { if (error) throw error; return data; };
const handle = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) {
    if (isMissingTableError(err)) return res.status(409).json(MIGRATION);
    if (err.status) return res.status(err.status).json({ error: err.message });
    errorLog.record('announcements', err.message, { method: req.method, path: req.route && req.route.path });
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
  return undefined;
};

// GET /api/announcements?page=home — what this page shows now
router.get('/', async (req, res) => {
  res.set('Cache-Control', 'no-cache');
  try { res.json(await current(req.query.page === 'home')); } catch (err) {
    // An announcement is never worth an error on a visitor's page
    errorLog.record('announcements', err.message);
    res.json({ announcements: [], next_change_at: null });
  }
});

router.use(requireAuth);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json({ error: 'Not found.' })));

const view = (a) => ({ ...a, state: stateOf(a), starts_local: wallClock(Date.parse(a.starts_at), a.timezone), ends_local: wallClock(Date.parse(a.ends_at), a.timezone) });

router.get('/admin/all', handle(async (req, res) => {
  const [rows, settings] = await Promise.all([
    supabase.from('special_announcements').select('*').order('starts_at', { ascending: false }).limit(300),
    supabase.from('announcement_settings').select('enabled, max_visible, default_timezone').eq('id', 1).maybeSingle()
  ]);
  const list = must(rows).map(view);
  const live = list.filter(a => a.state === 'live');
  // Tell the administrator when a live announcement is hidden by a more important one
  const [home, site] = await Promise.all([current(true), current(false)]);
  const visible = new Set([...home.announcements, ...site.announcements].map(a => a.id));
  res.json({ announcements: list.map(a => ({ ...a, hidden_by_priority: live.includes(a) && !visible.has(a.id) })), settings: must(settings) || DEFAULT_SETTINGS });
}));

router.put('/admin/settings', requireRole('admin'), handle(async (req, res) => {
  const b = req.body || {};
  const max = Number(b.max_visible);
  if (!Number.isInteger(max) || max < 1 || max > 4) throw fail(400, 'Choose between 1 and 4 announcements per page.');
  if (!isTimezone(b.default_timezone)) throw fail(400, 'Choose a time zone from the list.');
  const settings = must(await supabase.from('announcement_settings').update({ enabled: b.enabled === true, max_visible: max, default_timezone: b.default_timezone, updated_by: req.session.user.username, updated_at: new Date().toISOString() }).eq('id', 1).select('enabled, max_visible, default_timezone').single());
  forget();
  logActivity(req.session.user, 'announcement_settings_updated', `Announcements ${settings.enabled ? 'on' : 'off'}, up to ${max} per page`);
  res.json({ settings });
}));

function readAnnouncement(b) {
  const oneOf = (v, list, what) => { if (!list.includes(v)) throw fail(400, `Choose ${what}.`); return v; };
  const url = (v, what) => { const raw = sanitizeString(v, 1000); const ok = sanitizeUrl(raw, 1000); if (raw && !ok) throw fail(400, `${what} must be a web address starting with https://, or a page of this website such as /contact.`); return ok || null; };
  const colour = (v, what) => { if (!HEX_RE.test(String(v))) throw fail(400, `Choose a valid ${what} colour.`); return v.toLowerCase(); };
  const a = {
    title: sanitizeString(b.title, 120), message: sanitizeString(b.message, 500).replace(/\s+/g, ' '), occasion: sanitizeString(b.occasion, 80) || 'Special Company Announcement',
    image_url: url(b.image_url, 'The banner image'), link_url: url(b.link_url, 'The link'), link_label: sanitizeString(b.link_label, 40) || null,
    text_color: colour(b.text_color, 'text'), background_color: colour(b.background_color, 'background'), accent_color: colour(b.accent_color, 'accent'),
    animation: oneOf(b.animation, ANIMATIONS, 'an animation style'), position: oneOf(b.position, POSITIONS, 'a display position'), scope: oneOf(b.scope, SCOPES, 'where it appears'),
    timezone: b.timezone, priority: Number(b.priority), dismissible: b.dismissible !== false, published: b.published === true
  };
  if (a.title.length < 2) throw fail(400, 'Enter the announcement title.');
  if (a.message.length < 2) throw fail(400, 'Enter the announcement message.');
  if (!isTimezone(a.timezone)) throw fail(400, 'Choose a time zone from the list.');
  if (!Number.isInteger(a.priority) || a.priority < 1 || a.priority > 10) throw fail(400, 'Priority is a number from 1 to 10.');
  if (a.position === 'hero') a.scope = 'home';
  if (!a.link_url) a.link_label = null;
  a.starts_at = zonedToUtc(b.starts_local, a.timezone);
  a.ends_at = zonedToUtc(b.ends_local, a.timezone);
  if (!a.starts_at) throw fail(400, 'Choose the start date and time.');
  if (!a.ends_at) throw fail(400, 'Choose the end date and time.');
  if (a.ends_at <= a.starts_at) throw fail(400, 'The end must be after the start.');
  return a;
}
const canPublish = (a) => { if (a.published && Date.parse(a.ends_at) <= Date.now()) throw fail(400, 'The end date has already passed. Choose a later end date to publish this announcement.'); };

router.post('/', handle(async (req, res) => {
  const a = readAnnouncement(req.body || {});
  canPublish(a);
  const row = must(await supabase.from('special_announcements').insert({ ...a, created_by: req.session.user.username }).select('*').single());
  forget();
  logActivity(req.session.user, 'announcement_created', `${a.published ? 'Published' : 'Saved a draft of'} the announcement "${a.title}"`);
  res.status(201).json({ announcement: view(row) });
}));

router.put('/:id', handle(async (req, res) => {
  const a = readAnnouncement(req.body || {});
  canPublish(a);
  const [row] = must(await supabase.from('special_announcements').update({ ...a, updated_by: req.session.user.username, updated_at: new Date().toISOString() }).eq('id', req.params.id).select('*'));
  if (!row) throw fail(404, 'Announcement not found.');
  forget();
  logActivity(req.session.user, 'announcement_edited', `Edited the announcement "${a.title}"`);
  res.json({ announcement: view(row) });
}));

router.post('/:id/publish', handle(async (req, res) => {
  const published = (req.body || {}).published === true;
  const old = must(await supabase.from('special_announcements').select('id, title, ends_at').eq('id', req.params.id).maybeSingle());
  if (!old) throw fail(404, 'Announcement not found.');
  canPublish({ ...old, published });
  const row = must(await supabase.from('special_announcements').update({ published, updated_by: req.session.user.username, updated_at: new Date().toISOString() }).eq('id', old.id).select('*').single());
  forget();
  logActivity(req.session.user, published ? 'announcement_published' : 'announcement_unpublished', `${published ? 'Published' : 'Unpublished'} the announcement "${old.title}"`);
  res.json({ announcement: view(row) });
}));

router.delete('/:id', handle(async (req, res) => {
  const [row] = must(await supabase.from('special_announcements').delete().eq('id', req.params.id).select('title'));
  if (!row) throw fail(404, 'Announcement not found.');
  forget();
  logActivity(req.session.user, 'announcement_deleted', `Deleted the announcement "${row.title}"`);
  res.json({ success: true });
}));

module.exports = router;
