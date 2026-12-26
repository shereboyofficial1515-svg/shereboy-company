// server/botCheck.js
// Bot protection without a third-party CAPTCHA (no tracking, nothing for visitors to
// solve by hand). The server hides a number inside a signed hash; the visitor's browser
// has to find it by trying them all, which takes a moment. One person never notices, but
// sending requests in bulk becomes expensive. Each puzzle is signed, expires and works once.
const crypto = require('crypto');

const MAX_NUMBER = 250000; // under a second on a laptop, a few on a basic phone, done while the form is filled in
const LIFETIME_MS = 20 * 60 * 1000;
const secret = crypto.createHmac('sha256', process.env.SESSION_SECRET || crypto.randomBytes(32)).update('bot-check').digest();
const used = new Map(); // salt -> expiry

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('hex');

function createChallenge() {
  const salt = `${Date.now() + LIFETIME_MS}.${crypto.randomBytes(12).toString('hex')}`;
  const challenge = sha(`${salt}.${crypto.randomInt(MAX_NUMBER)}`);
  return { salt, challenge, signature: sign(`${salt}.${challenge}`), max: MAX_NUMBER };
}

function verifySolution(input) {
  const { salt, challenge, signature, number } = input && typeof input === 'object' ? input : {};
  if (![salt, challenge, signature].every(v => typeof v === 'string' && v.length <= 100) || !Number.isInteger(number)) return false;
  const expected = Buffer.from(sign(`${salt}.${challenge}`));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false;
  const now = Date.now();
  const expires = Number(salt.split('.')[0]);
  if (!(expires > now) || used.has(salt) || sha(`${salt}.${number}`) !== challenge) return false;
  used.forEach((exp, key) => { if (exp < now) used.delete(key); });
  used.set(salt, expires);
  return true;
}

module.exports = { createChallenge, verifySolution };
