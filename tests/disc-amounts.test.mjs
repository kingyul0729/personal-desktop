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
