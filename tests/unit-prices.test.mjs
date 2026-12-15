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
  const ok = cleanPriceSpots([{ folder: '색소', name: '스페셜 토닝 01', spots: [{ x0: 0.8202, y0: 0.1236, x1: 0.92, y1: 0.1907, price: 1320000, label: '스페셜 토닝 01' }, { x: 0.49, y: 0.76, price: 220000, label: '양측' }] }]);
  assert.equal(ok.length, 1);
  assert.deepEqual(ok[0].spots[0], { x0: 0.8202, y0: 0.1236, x1: 0.92, y1: 0.1907, price: 1320000, label: '스페셜 토닝 01' });
  assert.deepEqual(ok[0].spots[1], { x0: 0.4, y0: 0.727, x1: 0.49, y1: 0.793, price: 220000, label: '양측' }); // 예전 점 파일 → 상자
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [{ x: 1.4, y: 0.1, price: 1, label: 'x' }] }]), null);
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [{ x0: 0.5, y0: 0.1, x1: 0.4, y1: 0.2, price: 1, label: 'x' }] }]), null); // 뒤집힌 상자
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [{ x: 0.4, y: 0.1, price: 99.5, label: 'x' }] }]), null);
  assert.equal(cleanPriceSpots([{ folder: '색소', name: 'a', spots: [] }]), null);
  // 흉터 '양볼 시술 시 추가': base = 더해지는 같은 그림 가격 이름, 없는 이름이면 받지 않음
  const box = { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.15 };
  const add = cleanPriceSpots([{ folder: '흉터', name: '흉터 프로그램', spots: [{ ...box, price: 1760000, label: '양볼' }, { ...box, price: 110000, label: '코 / 미간', base: ['양볼'] }] }]);
  assert.deepEqual(add[0].spots[1].base, ['양볼']);
  assert.equal(cleanPriceSpots([{ folder: '흉터', name: '흉터 프로그램', spots: [{ ...box, price: 110000, label: '코 / 미간', base: ['양볼'] }] }]), null);
});

test('user 12-15: 보톡스 표 한 장 보기 — 계산기 하나에 표(칸 이름·줄마다 칸 수만큼 정가)', async () => {
  const { cleanPriceSpots } = await import('../worker/unitPrices.js');
  const box = { x0: 0.92, y0: 0.18, x1: 0.96, y1: 0.21, price: 55000, label: '보톡스' };
  const table = { cols: ['뉴럭스 국산', '제오민 수입'], rows: [{ label: '주름 보톡스', prices: [55000, 110000] }, { label: '종아리 보톡스', prices: [330000, 660000] }] };
  const ok = cleanPriceSpots([{ folder: '보톡스', name: '보톡스', spots: [{ ...box, table }] }]);
  assert.deepEqual(ok[0].spots[0].table, table);
  assert.equal(cleanPriceSpots([{ folder: '보톡스', name: '보톡스', spots: [{ ...box, table: { cols: ['a', 'b'], rows: [{ label: 'x', prices: [1] }] } }] }]), null); // 칸 수가 다름
  assert.equal(cleanPriceSpots([{ folder: '보톡스', name: '보톡스', spots: [{ ...box, table: { cols: [], rows: [] } }] }]), null);
  assert.equal(cleanPriceSpots([{ folder: '보톡스', name: '보톡스', spots: [{ ...box, table: { cols: ['a'], rows: [{ label: 'x', prices: [-5] }] } }] }]), null);
});
