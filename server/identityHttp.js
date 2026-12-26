// server/identityHttp.js
// Request helpers shared by the ID card routes: errors, image uploads to the private
// bucket, and the check for who may assign or confirm executive positions.
const crypto = require('crypto');
const multer = require('multer');
const supabase = require('./database');
const { isMissingTableError, isMissingColumnError } = require('./dbCompat');
const { TYPES, PRIVATE_BUCKET, bucketProblem } = require('./uploadStore');
const errorLog = require('./errorLog');
const { MIGRATION } = require('./identityShared');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const nowIso = () => new Date().toISOString();

const fail = (status, message) => Object.assign(new Error(message), { status });
const must = ({ data, error }) => { if (error) throw error; return data; };
const handle = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) {
    if (isMissingTableError(err) || isMissingColumnError(err)) return res.status(409).json(MIGRATION);
    if (err.status) return res.status(err.status).json({ error: err.message });
    errorLog.record('identity', err.message, { method: req.method, path: req.route && req.route.path });
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
  return undefined;
};

/** Reads a form with images. `names` are the file fields, one file each. */
const receiveImages = (names, maxMb, what) => (req, res, next) => multer({
  storage: multer.memoryStorage(), limits: { fileSize: maxMb * 1024 * 1024, files: names.length, fields: 40, fieldSize: 60000 },
  fileFilter: (r, file, cb) => (IMAGE_TYPES.includes(file.mimetype) ? cb(null, true) : cb(fail(400, `${what} must be a JPEG, PNG or WEBP image.`)))
}).fields(names.map(name => ({ name, maxCount: 1 })))(req, res, (err) => {
  if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `${what} can be up to ${maxMb}MB.` : (err.status ? err.message : 'The form could not be read. Please try again.') });
  req.images = {};
  for (const name of names) {
    const file = req.files && req.files[name] && req.files[name][0];
    if (file && !TYPES[file.mimetype].sig(file.buffer)) return res.status(400).json({ error: 'That file is not a genuine JPEG, PNG or WEBP image.' });
    if (file) req.images[name] = file;
  }
  return next();
});

async function storePrivate(folder, file, what) {
  const problem = await bucketProblem(PRIVATE_BUCKET, false);
  if (problem) throw fail(503, `${what} could not be stored. ${problem}`);
  const path = `${folder}/${crypto.randomBytes(8).toString('hex')}.${TYPES[file.mimetype].ext}`;
  const { error } = await supabase.storage.from(PRIVATE_BUCKET).upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
  if (error) throw fail(503, `${what} could not be stored: ${error.message}`);
  return path;
}
const dropPrivate = (path) => supabase.storage.from(PRIVATE_BUCKET).remove([path]).then(({ error }) => { if (error) errorLog.record('identity', `Old file not removed: ${error.message}`); }, () => {});

/** Sends a private image to a signed-in administrator. Addresses carry a version, so the browser may keep it briefly. */
async function sendPrivate(res, path, mime) {
  const { data, error } = await supabase.storage.from(PRIVATE_BUCKET).download(path);
  if (error) throw fail(502, 'The image could not be loaded from storage.');
  res.set('Cache-Control', 'private, max-age=600').type(mime).send(Buffer.from(await data.arrayBuffer()));
}

/** The main administrator, or an administrator they have authorized. Read from the database each time. */
async function hasExecutiveAuthority(user) {
  if (!user || user.role !== 'admin') return false;
  if (user.id === 'root-admin') return true;
  const { data, error } = await supabase.from('users').select('executive_authority').eq('id', user.id).maybeSingle();
  if (error && !isMissingColumnError(error)) throw error;
  return !!(data && data.executive_authority === true);
}
async function needAuthority(user, what) {
  if (!await hasExecutiveAuthority(user)) throw fail(403, `Only an administrator authorized for executive positions can ${what}. The main administrator grants this under Administrator Accounts.`);
}

module.exports = { UUID_RE, nowIso, fail, must, handle, receiveImages, storePrivate, dropPrivate, sendPrivate, hasExecutiveAuthority, needAuthority };
