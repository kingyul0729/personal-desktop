import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanDiscAmounts } from '../worker/unitPrices.js';

test('user 11-29: 할인 적용가 자주 쓰는 금액 정리', () => {
  assert.deepEqual(cleanDiscAmounts([10, 20.5, 10]), [10, 20.5]);
  assert.deepEqual(cleanDiscAmounts([]), []);
  assert.equal(cleanDiscAmounts([0]), null);
  assert.equal(cleanDiscAmounts('x'), null);
});

test('user 11-29: 할인 적용가 = 정가 × (100 − 할인율)%, 원 단위 반올림', async () => {
  const won = (man, r) => Math.round(man * 10000 * (100 - r) / 100);
  assert.equal(won(12.3, 10), 110700);
  assert.equal(won(12.3, 15), 104550);
  assert.equal(won(12.3, 20), 98400);
});

test('user 11-29: 할인 적용가 기본 금액은 처음 한 번만', async () => {
  const { handleUnitPrices } = await import('../worker/unitPrices.js');
  const rows = new Map();
  const db = {
    exec: async () => {},
    prepare: (sql) => ({ bind: (...a) => ({ run: async () => { if (/INSERT OR IGNORE/.test(sql) && !rows.has(2)) rows.set(2, a[0]); else if (/INSERT INTO/.test(sql)) rows.set(2, a[0]); } }), first: async () => rows.has(2) ? { data: rows.get(2) } : null }),
  };
  const get = async () => (await (await handleUnitPrices(new Request('https://x/api/unit-prices?kind=disc'), { INV_DB: db }, 'me')).json()).amounts;
  assert.deepEqual(await get(), [154, 165, 176, 99]);
  await handleUnitPrices(new Request('https://x/api/unit-prices?kind=disc', { method: 'POST', body: JSON.stringify({ amounts: [] }) }), { INV_DB: db }, 'me');
  assert.deepEqual(await get(), []);
});
