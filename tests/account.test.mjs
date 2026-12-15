import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import worker from '../cloudflare/worker.js';
import MIGRATIONS from '../cloudflare/migrations.js';

// 2026-12-15 사용자 '아이디 비밀번호 변경' — 환경설정 '로그인 계정' (가짜 이름·비밀번호만)
function d1(sqlite) {
  return {
    prepare(sql) { const s = sqlite.prepare(sql); const b = (...v) => ({
      async first() { return s.get(...v) ?? null; }, async all() { return { results: s.all(...v) }; },
      async run() { return { meta: { changes: s.run(...v).changes } }; },
    }); return { bind: b, ...b() }; },
    async batch(list) { const r = []; for (const s of list) r.push(await s.run()); return r; },
    async exec(sql) { sqlite.exec(sql); },
  };
}
const db = new DatabaseSync(':memory:');
// 앱 표 마이그레이션은 이 테스트와 무관 — 적용한 것으로 표시해 로그인 표(users·kv·audit)만 쓰게
db.exec('CREATE TABLE desktop_migrations (name TEXT PRIMARY KEY, applied_at TEXT)');
for (const m of MIGRATIONS) db.prepare('INSERT INTO desktop_migrations VALUES (?, ?)').run(m.name, 'now');
const env = { DB: d1(db), ASSETS: { fetch: async () => new Response('ok') } };
const post = async (path, body, cookie = '') => {
  const h = new Headers({ Origin: 'https://site.test', 'content-type': 'application/json' }); if (cookie) h.set('cookie', cookie);
  const r = await worker.fetch(new Request(`https://site.test${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }), env, {});
  return { status: r.status, data: await r.json(), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};

test('user 12-15: 로그인 계정 바꾸기 — 현재 비밀번호 확인 · 아이디·비밀번호 바꿈 · 겹치는 아이디 막음', async () => {
  const setup = await post('/auth/setup', { name: '팀장테스트', password: 'old-pass-1' });
  assert.equal(setup.status, 200);
  const c = setup.cookie;
  assert.equal((await post('/auth/account', { current: 'old-pass-1', new_name: '새아이디' })).status, 401, '로그인 없이는 안 됨');
  assert.equal((await post('/auth/account', { current: 'wrong', new_name: '새아이디' }, c)).status, 401);
  assert.equal((await post('/auth/account', { current: 'old-pass-1', new_name: '팀장테스트' }, c)).status, 400, '바뀐 것 없음');
  assert.equal((await post('/auth/account', { current: 'old-pass-1', new_password: '123' }, c)).status, 400, '6자 미만');
  db.prepare(`INSERT INTO users (name, pw_hash, role, active, created_at) VALUES ('다른직원', 'x', 'staff', 1, 'now')`).run();
  assert.equal((await post('/auth/account', { current: 'old-pass-1', new_name: '다른직원' }, c)).status, 409);
  const ok = await post('/auth/account', { current: 'old-pass-1', new_name: '새아이디', new_password: 'new-pass-2' }, c);
  assert.equal(ok.status, 200); assert.equal(ok.data.name, '새아이디'); assert.ok(ok.cookie.startsWith('dc_session='));
  assert.equal((await post('/auth/login', { name: '팀장테스트', password: 'old-pass-1' })).status, 401);
  assert.equal((await post('/auth/login', { name: '새아이디', password: 'old-pass-1' })).status, 401);
  assert.equal((await post('/auth/login', { name: '새아이디', password: 'new-pass-2' })).status, 200);
  // 관리자가 아닌 직원은 자기 계정도 못 바꿈
  db.prepare(`UPDATE users SET pw_hash = (SELECT pw_hash FROM users WHERE name = '새아이디') WHERE name = '다른직원'`).run();
  const staff = await post('/auth/login', { name: '다른직원', password: 'new-pass-2' });
  assert.equal(staff.status, 200);
  assert.equal((await post('/auth/account', { current: 'new-pass-2', new_name: '바꿔봄' }, staff.cookie)).status, 403);
  const log = db.prepare(`SELECT detail FROM audit WHERE action = 'account.change'`).all();
  assert.equal(log.length, 1); assert.ok(!JSON.stringify(log).includes('new-pass-2'), '비밀번호는 기록에 안 남음');
});
