import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
import { fixCheck } from '../worker/invCheck.js';

const b = await build({ entryPoints: ['src/app/numCheck.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent' });
const { checkLines } = await import(`data:text/javascript;base64,${Buffer.from(b.outputFiles[0].text).toString('base64')}`);

test('user 11-29 숫자 점검: 다 맞으면 빈 목록, 틀린 곳은 쉬운 문장', () => {
  const ok = { daily: { wrong: [] }, after: [{ item: 'A', status: 'applied' }], ledger: [], cancel: [], dupPay: [] };
  assert.deepEqual(checkLines(ok, { spend_total: 615000, payments: [{ name: '가', amount: 615000, status: '결제 완료' }, { name: '팀', amount: 9000, status: '팀장 결제' }] }), []);
  const bad = { daily: { wrong: [{ date: '2026-07-31', item: '모델링팩', photo: 12, app: 10 }] }, after: [{ item: '위드베라', status: 'skipped' }],
    ledger: [{ item: '해면', hospital: -2, vendor: 0 }], cancel: [{ date: '2026-11-06', item: '중화제' }], dupPay: [{ date: '2026-11-09', item: 'GA30%', n: 2 }] };
  const lines = checkLines(bad, { spend_total: 100, payments: [{ name: '미정업체', amount: 120, status: '—' }] });
  assert.deepEqual(lines, [
    '7/31 모델링팩 마감재고가 예전 사진은 12인데 앱은 10이에요',
    '위드베라 예전 출고 사진에 맞추는 기록이 안 들어갔어요',
    '해면 병원재고가 0보다 적어요 (-2)',
    '11/6 중화제 취소한 입고가 재고에서 안 빠졌어요',
    '11/9 GA30% 같은 주문의 결제가 2번 들어갔어요',
    '이달 결제 합계와 지출 합계가 20원 달라요',
    '미정업체 결제 시점이 안 정해져 결제 완료·결제 예정에 안 들어가요',
  ]);
});

test('fix-check: 취소했는데 증감이 남은 입고 · 한 주문에 돈 나간 기록 둘', async () => {
  const s = new DatabaseSync(':memory:');
  s.exec(`CREATE TABLE inv_meta (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE inv_items (id INTEGER PRIMARY KEY, name TEXT, hospital_stock REAL, vendor_stock REAL);
    CREATE TABLE inv_tx (id INTEGER PRIMARY KEY, item_id INT, date TEXT, kind TEXT, source TEXT, hospital_delta REAL, vendor_delta REAL, amount REAL, order_id INT, deleted_at INT, cancelled_at INT);
    INSERT INTO inv_items VALUES (1, '중화제', 5, 0);
    INSERT INTO inv_tx VALUES (1, 1, '2026-11-06', 'in', NULL, 2, 0, 1000, 7, NULL, 123), (2, 1, '2026-11-07', 'in', NULL, 2, 0, 1000, 7, NULL, NULL), (3, 1, '2026-11-08', 'in', NULL, 0, 0, 1000, 8, NULL, 9);`);
  const db = { prepare: q => { const st = s.prepare(q); let a = []; return { bind(...x) { a = x; return this; }, async all() { return { results: st.all(...a) }; } }; } };
  const r = await fixCheck(db);
  assert.deepEqual(r.cancel.map(c => c.date), ['2026-11-06']);
  assert.deepEqual(r.dupPay.map(d => [d.item, d.n]), [['중화제', 2]]);
  assert.equal(r.ok, false);
});
