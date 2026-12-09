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

test('user 12-09: 선결제가 위치 파일 — 비율 좌표·정가(원)·이름만, 틀린 줄이 있으면 통째로 거절', async () => {
  const { cleanPriceSpots } = await import('../worker/unitPrices.js');
  const ok = cleanPriceSpots([{ folder: '색소', name: '스페셜 토닝 01', spots: [{ x: 0.92, y: 0.165, price: 1320000, label: '스페셜 토닝 01' }, { x: 0.49, y: 0.76, price: 220000, label: '양측', dx: -0.03, dy: -0.03 }] }]);
  assert.equal(ok.length, 1);
  assert.deepEqual(ok[0].spots[1], { x: 0.49, y: 0.76, price: 220000, label: '양측', dx: -0.03, dy: -0.03 });
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [{ x: 1.4, y: 0.1, price: 1, label: 'x' }] }]), null);
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [{ x: 0.4, y: 0.1, price: 99.5, label: 'x' }] }]), null);
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [] }]), null);
});
