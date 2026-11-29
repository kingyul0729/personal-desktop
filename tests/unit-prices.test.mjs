import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleApi } from '../worker/index.js';

function d1(s) { return { prepare(q) { const st = s.prepare(q); let a = []; return { bind(...x) { a = x; return this; }, async all() { return { results: st.all(...a) }; }, async first() { return st.get(...a) ?? null; }, async run() { const r = st.run(...a); return { meta: { changes: r.changes } }; } }; }, async exec(q) { s.exec(q); } }; }
const env = () => ({ INV_DB: d1(new DatabaseSync(':memory:')), DB: d1(new DatabaseSync(':memory:')) });
const h = () => new Headers({ Origin: 'https://site.test', 'oai-authenticated-user-id': 'u1', 'oai-authenticated-user-email': 'a@b.test', 'Content-Type': 'application/json' });
const call = async (e, method = 'GET', body) => { const r = await handleApi(new Request('https://site.test/api/unit-prices', { method, headers: h(), body: body ? JSON.stringify(body) : undefined }), e); return { status: r.status, data: await r.json() }; };

test('user 11-29 단가표: 파일로 넣으면 통째로 바뀌고 금액순, 틀린 파일은 400', async () => {
  const e = env();
  assert.deepEqual((await call(e)).data.rows, []);
  const ok = await call(e, 'POST', { format: 'dachaeum-unit-prices', rows: [{ unit: 22, p3: 9.9, p5: 8.8 }, { unit: 15.4, p3: 6.6, p5: 5.5 }] });
  assert.equal(ok.status, 200);
  assert.deepEqual((await call(e)).data.rows.map(r => r.unit), [15.4, 22]);
  assert.equal((await call(e, 'POST', { format: 'x', rows: [] })).status, 400);
  assert.equal((await call(e, 'POST', { format: 'dachaeum-unit-prices', rows: [{ unit: 15.4, p3: 0, p5: 5.5 }] })).status, 400);
  assert.equal((await call(e)).data.rows.length, 2);
});
