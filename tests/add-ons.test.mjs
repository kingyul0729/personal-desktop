import test from 'node:test';
import assert from 'node:assert/strict';
import { addPool, resolveAdd, dupWith, mergeItems, priceOf, isLifting } from '../src/app/addOns.ts';

const P = (id, category, name, price, items = []) => ({ id, category, name, price, items });

test('user 12-11: 추가 시술 — 고르기 목록 · 병행 고객가 · 이미 든 시술', () => {
  const all = [
    P('1', '리프팅', '올리지오 300샷', 1000000, [{ name: '올리지오', label: '300샷', qty: null }]),
    P('2', '스킨부스터', '리투오 1회', 500000, [{ name: '리투오', qty: 1 }]),
    P('3', '리프팅', '리투오 1회 · 리프팅 병행', 400000, [{ name: '리투오', qty: 1 }]),
    P('4', '이벤트', '올케어 패키지', 300000),
    P('5', '색소', '스페셜 토닝 01', 990000, [{ name: '레블라이트 SI + 비타민 관리', qty: 4 }]),
  ];
  assert.deepEqual(addPool(all).map(p => p.id), ['1', '2', '5']);
  assert.ok(isLifting(all[0]));
  assert.equal(resolveAdd(all[1], all, true).price, 400000);
  assert.equal(resolveAdd(all[1], all, true).joint, true);
  assert.equal(resolveAdd(all[1], all, false).price, 500000);
  assert.deepEqual(dupWith([{ name: '레블라이트 SI', qty: 5 }], all[4]), ['레블라이트 SI']);
  assert.deepEqual(dupWith([{ name: '피코플러스', qty: 5 }], all[4]), []);
  assert.equal(mergeItems(all[0].items, [all[1]]).length, 2);
});

test('user 12-11: 금액 — 할인은 할인되는 몫에만 한 번, 중복 할인 없음', () => {
  const base = { price: 1320000, category: '색소', name: '스페셜 토닝 02' };
  const pico = { price: 500000, category: '색소', name: '피코플러스' };
  const botox = { price: 99000, category: '보톡스', name: '사각턱' };
  // 첫 등록: 그냥 더함
  assert.deepEqual(priceOf([base, pico], { kind: 'none' }), { full: 1820000, final: 1820000, discounted: false });
  // 재등록 5%: 보톡스는 제외
  assert.deepEqual(priceOf([base, pico, botox], { kind: 're' }), { full: 1919000, final: 1729000 + 99000, discounted: true });
  // 재등록인데 할인되는 몫이 없으면 할인 표시도 없음
  assert.equal(priceOf([botox], { kind: 're' }).discounted, false);
  // 선결제권 300(10%): 병행 고객가 · 이벤트는 정가 그대로
  const joint = { price: 400000, category: '스킨부스터', name: '리투오 1회', joint: true };
  assert.deepEqual(priceOf([base, joint], { kind: 'tier', tier: 300 }), { full: 1720000, final: 1188000 + 400000, discounted: true });
  assert.deepEqual(priceOf([base], { kind: 'tier', tier: 0 }), { full: 1320000, final: 1320000, discounted: false });
  // 금액이 없는 프로그램이 끼면 금액 없음
  assert.equal(priceOf([base, { price: null }], { kind: 'none' }).final, null);
});
