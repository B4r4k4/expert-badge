// Accounts and study progress for the study site, served at /api/* on Netlify.
// Storage: Netlify Blobs (no external service). Passwords: scrypt. Sessions: HMAC-signed tokens.
//
//   POST /api/register  {name, email, password}  -> {token, user}
//   POST /api/login     {email, password}        -> {token, user}
//   GET  /api/me                                  -> {user}
//   GET  /api/progress                            -> {data, updated}
//   PUT  /api/progress  {data}                    -> {updated}
//   POST /api/password  {current, password}       -> {ok}
//
// The signing secret is AUTH_SECRET if set in the Netlify environment, otherwise one is generated
// on first use and kept in the "accounts" store.
import { getStore } from '@netlify/blobs';
import crypto from 'node:crypto';

const TOKEN_DAYS = 90;
const MAX_PROGRESS = 4 * 1024 * 1024;           // bytes of JSON per user
const LOCK_FAILS = 8, LOCK_MIN = 15;            // login lockout per email

const accounts = () => getStore({ name: 'accounts', consistency: 'strong' });
const progress = () => getStore({ name: 'progress', consistency: 'strong' });

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});
const fail = (status, code) => json({ error: code }, status);

const b64u = buf => Buffer.from(buf).toString('base64url');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const normEmail = e => String(e || '').trim().toLowerCase();
const userKey = email => 'user/' + sha(email);

let secretCache = null;
async function secret(){
  if (secretCache) return secretCache;
  if (process.env.AUTH_SECRET) return (secretCache = process.env.AUTH_SECRET);
  const store = accounts();
  let s = await store.get('config/secret');
  if (!s) {
    await store.set('config/secret', b64u(crypto.randomBytes(48)), { onlyIfNew: true });
    s = await store.get('config/secret');
  }
  return (secretCache = s);
}

async function sign(uid, ver){
  const body = b64u(JSON.stringify({ uid, v: ver, exp: Date.now() + TOKEN_DAYS * 864e5 }));
  const mac = crypto.createHmac('sha256', await secret()).update(body).digest('base64url');
  return body + '.' + mac;
}

async function verify(req){
  const h = req.headers.get('authorization') || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [body, mac] = tok.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', await secret()).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { return null; }
  if (!p.uid || p.exp < Date.now()) return null;
  const uidx = await accounts().get('uid/' + p.uid, { type: 'json' });
  if (!uidx) return null;
  const user = await accounts().get(uidx.key, { type: 'json' });
  if (!user || (user.ver || 0) !== (p.v || 0)) return null;      // password change ends old sessions
  return user;
}

const scrypt = (pw, salt) => new Promise((ok, no) =>
  crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => e ? no(e) : ok(k)));

async function hashPw(pw){
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('base64'), hash: (await scrypt(pw, salt)).toString('base64') };
}
async function checkPw(pw, user){
  const k = await scrypt(pw, Buffer.from(user.salt, 'base64'));
  const h = Buffer.from(user.hash, 'base64');
  return k.length === h.length && crypto.timingSafeEqual(k, h);
}

const pub = u => ({ id: u.id, name: u.name, email: u.email, created: u.created });

async function readBody(req){
  const text = await req.text();
  if (text.length > MAX_PROGRESS + 1024) throw Object.assign(new Error('too_large'), { status: 413 });
  try { return JSON.parse(text || '{}'); } catch { throw Object.assign(new Error('bad_json'), { status: 400 }); }
}

const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
const validPw = p => typeof p === 'string' && p.length >= 8 && p.length <= 200;

async function register(req){
  const { name, email, password } = await readBody(req);
  const em = normEmail(email), nm = String(name || '').trim().slice(0, 80);
  if (!nm) return fail(400, 'name_required');
  if (!validEmail(em)) return fail(400, 'bad_email');
  if (!validPw(password)) return fail(400, 'weak_password');
  const store = accounts(), key = userKey(em);
  const user = { id: crypto.randomUUID(), name: nm, email: em, created: new Date().toISOString(), ver: 0, ...(await hashPw(password)) };
  if (await store.getMetadata(key)) return fail(409, 'email_taken');
  const res = await store.setJSON(key, user, { onlyIfNew: true });
  if (res && res.modified === false) return fail(409, 'email_taken');
  await store.setJSON('uid/' + user.id, { key });
  return json({ token: await sign(user.id, 0), user: pub(user) }, 201);
}

async function login(req){
  const { email, password } = await readBody(req);
  const em = normEmail(email);
  if (!validEmail(em) || typeof password !== 'string') return fail(400, 'bad_credentials');
  const store = accounts(), lockKey = 'lock/' + sha(em);
  const lock = await store.get(lockKey, { type: 'json' }) || { n: 0, t: 0 };
  if (lock.n >= LOCK_FAILS && Date.now() - lock.t < LOCK_MIN * 6e4) return fail(429, 'locked');
  const user = await store.get(userKey(em), { type: 'json' });
  const ok = user ? await checkPw(password, user) : (await scrypt(password, 'x'), false);   // same timing either way
  if (!ok) {
    const fresh = Date.now() - lock.t > LOCK_MIN * 6e4;
    await store.setJSON(lockKey, { n: fresh ? 1 : lock.n + 1, t: Date.now() });
    return fail(401, 'bad_credentials');
  }
  if (lock.n) await store.delete(lockKey);
  return json({ token: await sign(user.id, user.ver || 0), user: pub(user) });
}

async function changePassword(req, user){
  const { current, password } = await readBody(req);
  if (!await checkPw(String(current || ''), user)) return fail(401, 'bad_credentials');
  if (!validPw(password)) return fail(400, 'weak_password');
  const next = { ...user, ...(await hashPw(password)), ver: (user.ver || 0) + 1 };
  await accounts().setJSON(userKey(user.email), next);
  return json({ ok: true, token: await sign(user.id, next.ver) });
}

async function getProgress(user){
  const p = await progress().get(user.id, { type: 'json' });
  return json(p || { data: {}, updated: 0 });
}

async function putProgress(req, user){
  const { data } = await readBody(req);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(400, 'bad_data');
  const clean = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof k === 'string' && k.length <= 100 && typeof v === 'string') clean[k] = v;
  }
  if (JSON.stringify(clean).length > MAX_PROGRESS) return fail(413, 'too_large');
  const updated = Date.now();
  await progress().setJSON(user.id, { data: clean, updated });
  return json({ updated });
}

export default async (req) => {
  const route = new URL(req.url).pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  const m = req.method;
  try {
    if (route === 'register' && m === 'POST') return await register(req);
    if (route === 'login' && m === 'POST') return await login(req);
    const user = await verify(req);
    if (['me', 'progress', 'password'].includes(route) && !user) return fail(401, 'unauthorized');
    if (route === 'me' && m === 'GET') return json({ user: pub(user) });
    if (route === 'progress' && m === 'GET') return await getProgress(user);
    if (route === 'progress' && m === 'PUT') return await putProgress(req, user);
    if (route === 'password' && m === 'POST') return await changePassword(req, user);
    return fail(404, 'not_found');
  } catch (e) {
    if (e.status) return fail(e.status, e.message);
    console.error(e);
    return fail(500, 'server_error');
  }
};

export const config = { path: '/api/*' };
