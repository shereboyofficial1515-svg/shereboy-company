// Starts the real server in production mode against the in-memory database stand-in.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const PASSWORD = crypto.randomBytes(12).toString('hex');
const procs = [];
let ipN = 0;
const visitor = () => { ipN += 1; return `198.51.100.${ipN % 250}`; };

async function start({ port, dbPort, seed, dbArgs = [] }) {
  const file = path.join(os.tmpdir(), `seed-${process.pid}-${dbPort}.json`);
  fs.writeFileSync(file, JSON.stringify(seed));
  procs.push(spawn(process.execPath, [path.join(__dirname, 'mock-db.js'), file, String(dbPort), ...dbArgs], { stdio: 'ignore' }));
  procs.push(spawn(process.execPath, [path.join(__dirname, '..', '..', 'server', 'server.js')], {
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'production', PORT: String(port), SESSION_SECRET: 'y'.repeat(48), IDENTITY_TOKEN_SECRET: 'z'.repeat(48),
      SUPABASE_URL: `http://127.0.0.1:${dbPort}`, SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_STORAGE_BUCKET: 'shereboy-media', SUPABASE_PRIVATE_BUCKET: 'shereboy-private',
      ADMIN_USERNAME: 'testadmin', ADMIN_PASSWORD_HASH: bcrypt.hashSync(PASSWORD, 4),
      BLOG_API_BASE_URL: 'http://127.0.0.1:9', AFFILIATE_API_BASE_URL: 'http://127.0.0.1:9', SERVICE_WAKE_WINDOW_SECONDS: '1'
    },
    stdio: 'ignore'
  }));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i += 1) { try { await fetch(`${base}/robots.txt`); break; } catch { if (i > 250) throw new Error('server did not start'); await new Promise(r => setTimeout(r, 100)); } }
  const rows = async (t) => (await fetch(`http://127.0.0.1:${dbPort}/__db`).then(r => r.json()))[t];
  const patchDb = (t, filter, body) => fetch(`http://127.0.0.1:${dbPort}/rest/v1/${t}?${filter}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  function client() {
    let cookie = ''; let csrf = ''; const ip = visitor();
    const req = async (p, { method = 'GET', body, form, noCsrf } = {}) => {
      const h = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': ip };
      if (cookie) h.Cookie = cookie;
      if (method !== 'GET' && !noCsrf) h['X-CSRF-Token'] = csrf;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const r = await fetch(base + p, { method, headers: h, body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const buf = Buffer.from(await r.arrayBuffer()); let data; try { data = JSON.parse(buf.toString()); } catch { data = null; }
      return { status: r.status, data, buf, headers: r.headers };
    };
    return { req, async login(u, p = PASSWORD) { const r = await req('/api/auth/login', { method: 'POST', body: { username: u, password: p } }); csrf = (r.data && r.data.csrfToken) || ''; return r; } };
  }
  return { base, rows, patchDb, client };
}
const stop = () => procs.forEach(p => p.kill());
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(60)]);
const form = (fields, files = {}) => {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => { if (v !== undefined) fd.append(k, v); });
  Object.entries(files).forEach(([k, buf]) => { if (buf) fd.append(k, new Blob([buf], { type: 'image/png' }), `${k}.png`); });
  return fd;
};
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
module.exports = { start, stop, png, form, day, visitor };
