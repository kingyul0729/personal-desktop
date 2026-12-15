// dauril.com 배포용 Cloudflare Worker (금액 계산 데스크톱)
// 원래 앱(worker/index.js)은 OpenAI 호스팅의 로그인 헤더(oai-authenticated-user-*)를 믿고 동작한다.
// 이 파일은 그 앞에서 ① 다채움 직원 로그인(동의서 시스템과 같은 계정·같은 세션) ② DB 표 자동 생성
// ③ 파일 저장소(R2가 없으면 D1에 나눠 저장)를 맡고, 확인된 사용자만 원래 앱으로 넘긴다.
import app from '../worker/index.js';
import MIGRATIONS from './migrations.js';

const SESSION_COOKIE = 'dc_session';
const SESSION_DAYS = 1;   // 2026-11-23 사용자 '하루만 저장' (예전 30일)
// 2026-11-27 사용자 '밤 12시 되면 자동 로그아웃, 하루에 한 번 로그인': 로그인은 그날 한국 시간 밤 12시까지
const nextMidnightKst = (now = Date.now()) => { const H9 = 9 * 3600000, D = 86400000; return Math.floor((now + H9) / D) * D + D - H9; };
const untilMidnight = () => Math.max(60, Math.floor((nextMidnightKst() - Date.now()) / 1000));
const PBKDF2_ITER = 100000;
const enc = new TextEncoder();
const nowISO = () => new Date().toISOString();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uDec = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const randomToken = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64u(a); };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

// ───────── DB 준비: 동의서 시스템과 같은 D1을 쓴다 (users·kv 표 공유 → 같은 직원 계정) ─────────
const CORE = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, pw_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'staff', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_login TEXT)`,
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT NOT NULL, updated_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user TEXT, action TEXT NOT NULL, target TEXT, detail TEXT)`,
  `CREATE TABLE IF NOT EXISTS desktop_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS desktop_blobs (key TEXT NOT NULL, part INTEGER NOT NULL, mime TEXT, data BLOB NOT NULL, PRIMARY KEY (key, part))`
];
let ready = null;
function ensureDb(env) {
  if (!ready) ready = (async () => {
    await env.DB.batch(CORE.map(s => env.DB.prepare(s)));
    await env.DB.prepare(`INSERT OR IGNORE INTO kv (key, value, updated_at) VALUES ('session_secret', ?, ?)`).bind(randomToken(32), nowISO()).run();
    const done = new Set(((await env.DB.prepare('SELECT name FROM desktop_migrations').all()).results || []).map(r => r.name));
    for (const m of MIGRATIONS) {
      if (done.has(m.name)) continue;
      // drizzle 마이그레이션을 순서대로 1회만 적용
      await env.DB.batch(m.statements.map(s => env.DB.prepare(s)).concat([env.DB.prepare('INSERT INTO desktop_migrations (name, applied_at) VALUES (?, ?)').bind(m.name, nowISO())]));
    }
  })().catch(e => { ready = null; throw e; });
  return ready;
}

// ───────── 파일 저장소: R2(BUCKET)가 연결돼 있으면 그대로, 없으면 D1에 900KB 조각으로 저장 ─────────
const PART = 900 * 1024;
function d1Bucket(DB) {
  return {
    async put(key, value, opts) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer());
      const mime = opts && opts.httpMetadata && opts.httpMetadata.contentType || null;
      const stmts = [DB.prepare('DELETE FROM desktop_blobs WHERE key = ?').bind(key)];
      for (let i = 0, p = 0; i < Math.max(bytes.length, 1); i += PART, p++) stmts.push(DB.prepare('INSERT INTO desktop_blobs (key, part, mime, data) VALUES (?, ?, ?, ?)').bind(key, p, mime, bytes.subarray(i, i + PART)));
      for (let i = 0; i < stmts.length; i += 20) await DB.batch(stmts.slice(i, i + 20));
    },
    async get(key) {
      const rows = (await DB.prepare('SELECT part, mime, data FROM desktop_blobs WHERE key = ? ORDER BY part').bind(key).all()).results || [];
      if (!rows.length) return null;
      const parts = rows.map(r => new Uint8Array(r.data)), total = parts.reduce((a, b) => a + b.length, 0), out = new Uint8Array(total);
      let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
      return { body: out, size: total, httpMetadata: { contentType: rows[0].mime || undefined }, arrayBuffer: async () => out.buffer };
    },
    async delete(key) { await DB.prepare('DELETE FROM desktop_blobs WHERE key = ?').bind(key).run(); }
  };
}

// ───────── 로그인 (동의서 시스템과 같은 방식·같은 비밀값 → 한 번 로그인하면 둘 다 사용) ─────────
async function pbkdf2(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
}
async function hashPassword(pw) { const salt = new Uint8Array(16); crypto.getRandomValues(salt); return `pbkdf2$${PBKDF2_ITER}$${b64u(salt)}$${b64u(await pbkdf2(pw, salt, PBKDF2_ITER))}`; }
async function verifyPassword(pw, stored) {
  try { const [, iter, salt, hash] = stored.split('$'); const a = new Uint8Array(await pbkdf2(pw, b64uDec(salt), Number(iter))), b = b64uDec(hash);
    if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; } catch (e) { return false; }
}
async function secret(env) { if (env.SESSION_SECRET) return env.SESSION_SECRET; const r = await env.DB.prepare(`SELECT value FROM kv WHERE key='session_secret'`).first(); return r && r.value; }
async function hmac(sec, data) { const k = await crypto.subtle.importKey('raw', enc.encode(sec), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(data))); }
async function makeSession(env, u) { const p = b64u(enc.encode(JSON.stringify({ uid: u.id, name: u.name, role: u.role, exp: nextMidnightKst() }))); return p + '.' + await hmac(await secret(env), p); }
async function readSession(env, request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + SESSION_COOKIE + '=([^;]+)'));
  if (!m) return null; const [p, sig] = m[1].split('.'); if (!p || !sig || sig !== await hmac(await secret(env), p)) return null;
  try { const s = JSON.parse(new TextDecoder().decode(b64uDec(p))); if (!s.exp || s.exp < Date.now()) return null;
    // 예전 30일짜리 로그인(동의서 사이트에서 만든 것 포함)은 하루 넘게 남아 있으면 다시 로그인
    if (s.exp > Date.now() + SESSION_DAYS * 86400000 + 60000) return null;
    // 밤 12시(한국 시간)를 넘겨 남아 있는 로그인(예전 쿠키·동의서 사이트에서 만든 것 포함)은 12시에 끝
    if (s.exp > nextMidnightKst() + 60000) return null;
    // 중지된 계정은 바로 막는다
    const u = await env.DB.prepare('SELECT active FROM users WHERE id = ?').bind(s.uid).first(); return u && Number(u.active) ? s : null; } catch (e) { return null; }
}
function cookie(request, value, maxAge) {
  const u = new URL(request.url), secure = u.protocol === 'https:' ? '; Secure' : '';
  // dauril.com 과 consent.dauril.com 이 로그인을 함께 쓰도록 상위 도메인에 저장
  const domain = /(^|\.)dauril\.com$/.test(u.hostname) ? '; Domain=dauril.com' : '';
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}${domain}`;
}
const audit = (env, user, action, target, detail) => env.DB.prepare('INSERT INTO audit (at, user, action, target, detail) VALUES (?, ?, ?, ?, ?)').bind(nowISO(), user || null, action, target || null, detail ? String(detail).slice(0, 300) : null).run();

// 관리 비밀번호(2026-12-15 사용자 고른 안 '관리 비밀번호를 따로 두기'): 로그인 비밀번호를 누군가와 공유해도
// 계정(아이디·비밀번호)은 이것까지 알아야 바꿈. 새 표·칸 없이 kv 표에 해시로만(admin_pw:<계정 번호>),
// 틀리면 kv admin_pw_fail:<계정 번호>에 횟수를 세어 5번 틀리면 30분 잠금.
const ADMIN_PW_FAILS = 5, ADMIN_PW_LOCK_MS = 30 * 60 * 1000;
async function kvGet(env, key) { const r = await env.DB.prepare('SELECT value FROM kv WHERE key = ?').bind(key).first(); return r ? r.value : null; }
async function kvSet(env, key, value, by) { await env.DB.prepare('INSERT INTO kv (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by').bind(key, value, nowISO(), by || null).run(); }
async function kvDel(env, key) { await env.DB.prepare('DELETE FROM kv WHERE key = ?').bind(key).run(); }
const adminPwHash = (env, uid) => kvGet(env, 'admin_pw:' + uid);
// 맞으면 null, 아니면 돌려줄 오류 응답
async function checkAdminPw(env, u, given, stored) {
  const fk = 'admin_pw_fail:' + u.id;
  let f = {}; try { f = JSON.parse(await kvGet(env, fk) || '{}'); } catch { f = {}; }
  if (f.until && Date.now() < f.until) return json({ ok: false, error: '관리 비밀번호를 여러 번 틀려 30분 동안 바꿀 수 없습니다' }, 429);
  if (await verifyPassword(String(given || ''), stored)) { if (f.n) await kvDel(env, fk); return null; }
  const n = (f.until ? 0 : Number(f.n) || 0) + 1;
  await kvSet(env, fk, JSON.stringify(n >= ADMIN_PW_FAILS ? { n, until: Date.now() + ADMIN_PW_LOCK_MS } : { n }), u.name);
  await audit(env, u.name, 'admin_pw.fail', null, 'desktop');
  return json({ ok: false, error: n >= ADMIN_PW_FAILS ? '관리 비밀번호를 여러 번 틀려 30분 동안 바꿀 수 없습니다' : '관리 비밀번호가 맞지 않습니다' }, n >= ADMIN_PW_FAILS ? 429 : 401);
}

async function handleAuth(request, env, url) {
  const path = url.pathname;
  if (path === '/auth/state') {
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first(); const s = await readSession(env, request);
    const user = s ? { name: s.name, role: s.role } : null;
    if (user && s.role === 'admin') user.admin_pw = !!(await adminPwHash(env, s.uid));
    return json({ ok: true, needsSetup: !r || Number(r.n) === 0, user });
  }
  if (request.method !== 'POST') return json({ ok: false, error: '잘못된 요청' }, 405);
  if (request.headers.get('Origin') && request.headers.get('Origin') !== url.origin) return json({ ok: false, error: '요청을 확인할 수 없습니다' }, 403);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name || '').trim(), pw = String(body.password || '');
  if (path === '/auth/setup') {
    const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (r && Number(r.n) > 0) return json({ ok: false, error: '이미 관리자 계정이 있습니다' }, 403);
    if (!name) return json({ ok: false, error: '이름을 입력해 주세요' }, 400);
    if (pw.length < 6) return json({ ok: false, error: '비밀번호는 6자 이상이어야 합니다' }, 400);
    await env.DB.prepare(`INSERT INTO users (name, pw_hash, role, active, created_at) VALUES (?, ?, 'admin', 1, ?)`).bind(name, await hashPassword(pw), nowISO()).run();
    const u = await env.DB.prepare('SELECT id, name, role FROM users WHERE name = ?').bind(name).first();
    await audit(env, name, 'setup.admin', 'desktop');
    return json({ ok: true }, 200, { 'set-cookie': cookie(request, await makeSession(env, u), untilMidnight()) });
  }
  if (path === '/auth/login') {
    const u = await env.DB.prepare('SELECT id, name, role, active, pw_hash FROM users WHERE name = ?').bind(name).first();
    if (!u || !Number(u.active) || !(await verifyPassword(pw, u.pw_hash))) { await audit(env, null, 'login.fail', name, 'desktop'); return json({ ok: false, error: '이름 또는 비밀번호가 맞지 않습니다' }, 401); }
    await env.DB.prepare('UPDATE users SET last_login = ? WHERE id = ?').bind(nowISO(), u.id).run();
    await audit(env, u.name, 'login', null, 'desktop');
    return json({ ok: true }, 200, { 'set-cookie': cookie(request, await makeSession(env, { id: u.id, name: u.name, role: u.role }), untilMidnight()) });
  }
  // 로그인 계정 바꾸기(2026-12-15 사용자 '아이디 비밀번호 변경' · 고른 안 '환경설정에 칸'): 로그인한 본인만, 현재 비밀번호를 맞혀야
  // 새 아이디(이름)·새 비밀번호로 바꿈. 비밀번호는 해시로만 저장, 기록(audit)에는 아이디 바뀐 것만 남기고 비밀번호는 남기지 않음.
  // 앱 자료는 계정 번호(uid)로 묶여 있어 아이디를 바꿔도 그대로이고, 동의서 사이트와 같은 계정이라 거기도 같이 바뀜.
  if (path === '/auth/account') {
    const s = await readSession(env, request); if (!s) return json({ ok: false, error: '로그인 후 이용해 주세요' }, 401);
    const u = await env.DB.prepare('SELECT id, name, role, pw_hash FROM users WHERE id = ?').bind(s.uid).first();
    if (!u) return json({ ok: false, error: '계정을 찾을 수 없습니다' }, 404);
    // 2026-12-15 사용자 '나만 바꿀 수 있게': 관리자(admin) 계정만
    if (u.role !== 'admin') return json({ ok: false, error: '관리자만 바꿀 수 있습니다' }, 403);
    const current = String(body.current || ''), newName = String(body.new_name ?? u.name).trim(), newPw = String(body.new_password || '');
    const apw = await adminPwHash(env, u.id);
    if (!apw) return json({ ok: false, error: '관리 비밀번호를 먼저 만들어 주세요' }, 403);
    if (!(await verifyPassword(current, u.pw_hash))) { await audit(env, u.name, 'account.fail', null, 'desktop'); return json({ ok: false, error: '현재 비밀번호가 맞지 않습니다' }, 401); }
    const bad = await checkAdminPw(env, u, body.admin_pw, apw); if (bad) return bad;
    if (newPw && await verifyPassword(newPw, apw)) return json({ ok: false, error: '로그인 비밀번호는 관리 비밀번호와 달라야 합니다' }, 400);
    if (!newName) return json({ ok: false, error: '아이디를 입력해 주세요' }, 400);
    if (newName.length > 40) return json({ ok: false, error: '아이디는 40자까지입니다' }, 400);
    if (newPw && newPw.length < 6) return json({ ok: false, error: '비밀번호는 6자 이상이어야 합니다' }, 400);
    if (newName === u.name && !newPw) return json({ ok: false, error: '바뀐 내용이 없습니다' }, 400);
    if (newName !== u.name && await env.DB.prepare('SELECT id FROM users WHERE name = ? AND id <> ?').bind(newName, u.id).first()) return json({ ok: false, error: '이미 쓰는 아이디입니다' }, 409);
    await env.DB.prepare('UPDATE users SET name = ?, pw_hash = ? WHERE id = ?').bind(newName, newPw ? await hashPassword(newPw) : u.pw_hash, u.id).run();
    await audit(env, newName, 'account.change', newName !== u.name ? `${u.name} → ${newName}` : null, newPw ? 'desktop · 비밀번호 바꿈' : 'desktop');
    return json({ ok: true, name: newName }, 200, { 'set-cookie': cookie(request, await makeSession(env, { id: u.id, name: newName, role: u.role }), untilMidnight()) });
  }
  // 관리 비밀번호 만들기·바꾸기: 관리자 본인만. 처음 만들 때는 로그인 비밀번호, 바꿀 때는 지금 관리 비밀번호를 맞혀야 함.
  if (path === '/auth/admin-pw') {
    const s = await readSession(env, request); if (!s) return json({ ok: false, error: '로그인 후 이용해 주세요' }, 401);
    const u = await env.DB.prepare('SELECT id, name, role, pw_hash FROM users WHERE id = ?').bind(s.uid).first();
    if (!u) return json({ ok: false, error: '계정을 찾을 수 없습니다' }, 404);
    if (u.role !== 'admin') return json({ ok: false, error: '관리자만 바꿀 수 있습니다' }, 403);
    const next = String(body.new_admin_pw || ''), apw = await adminPwHash(env, u.id);
    if (apw) { const bad = await checkAdminPw(env, u, body.admin_pw, apw); if (bad) return bad; }
    else if (!(await verifyPassword(String(body.current || ''), u.pw_hash))) { await audit(env, u.name, 'admin_pw.fail', null, 'desktop'); return json({ ok: false, error: '로그인 비밀번호가 맞지 않습니다' }, 401); }
    if (next.length < 6) return json({ ok: false, error: '관리 비밀번호는 6자 이상이어야 합니다' }, 400);
    if (await verifyPassword(next, u.pw_hash)) return json({ ok: false, error: '관리 비밀번호는 로그인 비밀번호와 달라야 합니다' }, 400);
    await kvSet(env, 'admin_pw:' + u.id, await hashPassword(next), u.name);
    await audit(env, u.name, apw ? 'admin_pw.change' : 'admin_pw.set', null, 'desktop');
    return json({ ok: true });
  }
  if (path === '/auth/logout') return json({ ok: true }, 200, { 'set-cookie': cookie(request, '', 0) });
  return json({ ok: false, error: '없는 주소' }, 404);
}

const PUBLIC = p => p === '/login.html' || p === '/favicon.svg' || p.startsWith('/fonts/') || p === '/icons/pink-folder-ribbon.png' || p === '/wallpapers/pink-cloud-grid.png';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      await ensureDb(env);
      if (url.pathname === '/auth/signout') return new Response(null, { status: 302, headers: { Location: '/login.html', 'set-cookie': cookie(request, '', 0), 'cache-control': 'no-store' } });
      if (url.pathname === '/signin-with-chatgpt') return Response.redirect(url.origin + '/login.html', 302);
      if (url.pathname.startsWith('/auth/')) return await handleAuth(request, env, url);
      const s = await readSession(env, request);
      if (!s) {
        if (PUBLIC(url.pathname)) return env.ASSETS.fetch(request);
        if (url.pathname.startsWith('/api/')) return json({ error: '로그인 후 이용해 주세요.' }, 401);
        return Response.redirect(url.origin + '/login.html?next=' + encodeURIComponent(url.pathname + url.search), 302);
      }
      if (url.pathname === '/login.html') return Response.redirect(url.origin + '/', 302);
      // 원래 앱이 기대하는 로그인 헤더를 서버에서 채운다 (브라우저가 보낸 같은 이름의 헤더는 버림)
      const h = new Headers(request.headers);
      for (const k of [...h.keys()]) if (k.toLowerCase().startsWith('oai-')) h.delete(k);
      h.set('oai-authenticated-user-id', 'dauril:' + s.uid);
      h.set('oai-authenticated-user-email', 'staff' + s.uid + '@dauril.com');   // 헤더는 영문만 가능
      const req = new Request(request, { headers: h });
      const appEnv = { ...env, BUCKET: env.BUCKET || d1Bucket(env.DB) };
      const res = await app.fetch(req, appEnv, ctx);
      const out = new Response(res.body, res);
      out.headers.set('x-content-type-options', 'nosniff');
      if (!url.pathname.startsWith('/api/') && (url.pathname === '/' || url.pathname.endsWith('.html'))) out.headers.set('cache-control', 'no-cache');
      return out;
    } catch (e) {
      console.error('[dauril-desktop]', e && e.stack || e);
      return new Response('서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.\n' + (e && e.message || ''), { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  }
};
