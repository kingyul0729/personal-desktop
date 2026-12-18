import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'lent-')), 'm.mjs');
const r = await build({ entryPoints: ['src/app/lentigoCompare.ts'], bundle: true, format: 'esm', write: false });
writeFileSync(out, r.outputFiles[0].text);
const L = await import(pathToFileURL(out).href);
const { compareRows } = await import(pathToFileURL(await (async () => { const o = join(mkdtempSync(join(tmpdir(), 'pc-')), 'p.mjs'); const b = await build({ entryPoints: ['src/app/programCompare.ts'], bundle: true, format: 'esm', write: false }); writeFileSync(o, b.outputFiles[0].text); return o; })()).href);

const items = [{ name: '피코 532', qty: 1 }, { name: '레블라이트 SI', qty: 4 }];
const list = [
  { id: 'a', category: '색소', name: '스페셜 토닝 03', price: 1000, items: [{ name: '레블라이트 SI + 비타민 관리', qty: 4 }] },
  { id: 'b', category: '색소', name: '스페셜 토닝 03 추가 관리(1개)', price: 1100, items: [{ name: '레블라이트 SI + 비타민 관리', qty: 4 }, { name: '추가 관리', qty: null, label: '1개 +11만원' }] },
  { id: 's2', category: '색소', name: '흑자 제거 (1cm 초과 ~ 2cm 이하)', price: 44, items },
  { id: 's1', category: '색소', name: '흑자 제거 (1cm 이하)', price: 33, items },
];

test('user 11-27: 흑자 제거 — 크기별 개수 × 등록 금액, 회차는 그대로, PICO 532 한 줄', () => {
  const sizes = L.lentigoSizes(list);
  assert.deepEqual(sizes.map(z => z.size), ['1cm 이하', '1cm 초과 ~ 2cm 이하']);
  const v = L.lentigoProgram(sizes, { s1: 3, s2: 1 });
  assert.equal(v.price, Math.round((33 * 3 + 44) * 0.7)); // 4개 → 30% 할인
  assert.deepEqual(v.items, [{ name: L.PICO_ROW, qty: null, label: '4개' }, { name: '레블라이트 SI', qty: 4 }]);
  assert.deepEqual(L.withLentigo(list, v).map(p => p.id), ['a', 'b', 'lentigo']);
  const other = L.withPicoRow(list[1]);
  const rows = compareRows(v.items, other.items);
  const pico = rows.find(x => x.name === L.PICO_ROW);
  assert.equal(pico.a.count, '4개'); assert.equal(L.PICO_ROW, 'PICO 532'); assert.equal(L.picoQty(sizes), 1); assert.equal(pico.b.count, '얼굴 전체');
  assert.equal(rows.find(x => x.name === '레블라이트 SI').a.count, '4회');
  assert.deepEqual(L.extraSplit(list[1], list), { base: 1000, extra: 100 });
  assert.equal(L.extraSplit(list[0], list), null);
});

test('user 11-27: 흑자 개수 할인 — 크기 무관 전체 개수, 정상 총액에 한 번, 4개 이상 30%(12-18)', () => {
  const sizes = L.lentigoSizes(list);
  assert.deepEqual([1, 2, 3, 4, 5].map(L.lentigoRate), [0, 0.1, 0.2, 0.3, 0.3]); // 12-18: 4개 이상 30%
  assert.deepEqual(L.lentigoTotal(sizes, { s1: 1 }), { n: 1, normal: 33, rate: 0, off: 0, final: 33 });
  assert.deepEqual(L.lentigoTotal(sizes, { s1: 1, s2: 1 }), { n: 2, normal: 77, rate: 0.1, off: 8, final: 69 });
  const five = L.lentigoTotal(sizes, { s1: 3, s2: 2 });
  assert.equal(five.normal, 187); assert.equal(five.off, 56); assert.equal(five.final, 131);
});

test('user 11-27: 스페셜 토닝 기본형 ↔ 추가 관리(1개) — 등록 금액만, 두 번 더하지 않음', () => {
  const ap = L.addonPair(list[0], list);
  assert.equal(ap.base.id, 'a'); assert.equal(ap.plus.id, 'b');
  assert.equal(L.addonPair(list[1], list).base.id, 'a');
  assert.equal(ap.plus.price, 1100);
  assert.equal(L.addonPair(list[2], list), null);
});

test('user 12-02: 새 스페셜 토닝 추가 관리 이름(가격표 그대로)도 흑자 비교에서 PICO 532 줄 · 얼굴 전체 CO₂는 따로', () => {
  const one = L.withPicoRow({ id: 'c', category: '색소', name: '스페셜 토닝 04 추가 관리(1개)', price: 1650000, items: [{ name: 'CO₂ 점 제거', qty: null, label: '포함' }, { name: 'CO₂ 제거 (점 포함 · 편평사마귀 · 비립종) / 흑자 PICO', qty: null, label: '택 1' }] });
  assert.deepEqual(one.items.map(i => [i.name, i.label]), [['CO₂ 점 제거', '포함'], [L.PICO_ROW, '얼굴 전체']]);
  const two = L.withPicoRow({ id: 'd', category: '색소', name: '스페셜 토닝 04 추가 관리(2개)', price: 1760000, items: [{ name: 'CO₂ 점 제거', qty: null, label: '포함' }, { name: 'CO₂ 병변 제거 (점 포함 · 편평사마귀 · 비립종) + 흑자 PICO', qty: null, label: '포함' }] });
  assert.deepEqual(two.items.map(i => [i.name, i.label]), [['CO₂ 점 제거', '포함'], [L.PICO_ROW, '얼굴 전체']]);
});

test('user 12-18: 흑자 집중 치료 비교 — 크기 짧게, 정상·할인·최종 원 단위, 할인율 칸 거르기, 오른쪽 짝', () => {
  assert.equal(L.sizeShort('1cm 이하'), '1cm');
  assert.equal(L.sizeShort('1cm 초과 ~ 2cm 이하'), '2cm');
  assert.equal(L.sizeShort('3cm 초과'), '3cm');
  const u = { 1: 330000, 2: 440000, 3: 550000, 4: 660000 }; // 사용자 문서의 계산 검증 예시(테스트 숫자만)
  const t = (c, n, r) => L.focusTotal(u[c], n, r);
  assert.deepEqual(t(1, 2, 0), { normal: 660000, off: 0, final: 660000 });
  assert.deepEqual(t(1, 2, 10), { normal: 660000, off: 66000, final: 594000 });
  assert.deepEqual(t(2, 2, 10), { normal: 880000, off: 88000, final: 792000 });
  assert.deepEqual(t(3, 2, 20), { normal: 1100000, off: 220000, final: 880000 });
  assert.deepEqual(t(4, 3, 10), { normal: 1980000, off: 198000, final: 1782000 });
  assert.equal(t(2, 3, 10).final, 1188000);
  assert.equal(t(1, 1, 12.5).off, 41250);
  assert.equal(L.focusTotal(333333, 1, 10).off, 33333); // 원 아래 반올림
  assert.equal(L.rateText('12.5'), '12.5');
  assert.equal(L.rateText('1a0'), '10');
  assert.equal(L.rateText('-5'), '5');
  assert.equal(L.rateText('100'), '100');
  assert.equal(L.rateText('101'), null);
  assert.equal(L.rateText('1.2.3'), null);
  assert.equal(L.rateText('05'), '5');
  assert.equal(L.rateText(''), '');
  const list = [{ id: 'a', name: '스페셜 토닝 03' }, { id: 'b', name: '스페셜 토닝 03 추가 관리(1개)' }, { id: 'c', name: '스페셜 토닝 03 추가 관리(2개)' }];
  assert.equal(L.toningPlus(list).id, 'b');
  assert.equal(L.isToningPlus(list[2]), false);
});

test('user 12-18 밤: 흑자 집중 치료 v2 — 크기별 개수 합산, 자동·직접 할인 하나만, 협의 금액, 스페셜 토닝 3·4 추가 치료', () => {
  const W = 10000;
  const sz = [{ id: 'a', size: '1cm 이하', price: 33 * W, items: [] }, { id: 'b', size: '2cm', price: 44 * W, items: [] }, { id: 'c', size: '3cm', price: 55 * W, items: [] }, { id: 'd', size: '4cm', price: 66 * W, items: [] }];
  const f = (counts, rate = null, nego = null) => L.focusCalc(sz, { counts, rate, nego });
  const chk = (r, normal, rate, final) => { assert.equal(r.normal, normal * W); assert.equal(r.rate, rate); assert.equal(r.final, Math.round(final * W)); };
  chk(f({ a: 1 }), 33, 0, 33);
  chk(f({ a: 2 }), 66, 10, 59.4);
  chk(f({ a: 1, b: 1 }), 77, 10, 69.3);
  chk(f({ a: 1, b: 1, c: 1 }), 132, 20, 105.6);
  chk(f({ a: 1, b: 1, c: 1, d: 1 }), 198, 30, 138.6);
  chk(f({ a: 5 }), 165, 30, 115.5);
  chk(f({ d: 4 }), 264, 30, 184.8);
  const m = f({ a: 2 }, 15); chk(m, 66, 15, 56.1); assert.equal(m.manual, true); assert.equal(m.auto, 10);
  assert.equal(f({ a: 2 }, 0).final, 66 * W); // 직접 0%도 직접 설정
  assert.equal(f({}).n, 2); // 처음 = 가장 작은 크기 2개
  assert.equal(f({ a: 4 }).pending, true);
  const ng = f({ a: 4 }, null, 100 * W); assert.equal(ng.final, 100 * W); assert.equal(ng.nego, true); assert.equal(ng.pending, false);
  assert.equal(f({ a: 3 }, null, 50 * W).final, Math.round(99 * W * 0.8));
  const man = w => String(w / W);
  assert.equal(L.diffText(165 * W, 105.6 * W, man), '59.4만원 추가');
  assert.equal(L.diffText(165 * W, 138.6 * W, man), '26.4만원 추가');
  assert.equal(L.diffText(165 * W, 184.8 * W, man), '19.8만원 절감');
  assert.equal(L.diffText(176 * W, 138.6 * W, man), '37.4만원 추가');
  assert.equal(L.diffText(165 * W, 165 * W, man), '동일 금액');
  assert.equal(L.manText('12a0.5'), '120.5'); assert.equal(L.manText('1.2.3'), null);
  const progs = [
    { id: 't1', category: '색소', name: '스페셜 토닝 01', price: 132 * W, items: [] },
    { id: 't3', category: '색소', name: '스페셜 토닝 03', price: 154 * W, items: [{ name: '스타룩스', qty: 1 }, { name: '레블라이트', qty: 4 }, { name: 'CO₂ 점 제거', qty: null, label: '포함' }] },
    { id: 't3a', category: '색소', name: '스페셜 토닝 03 추가 관리(1개)', price: 165 * W, items: [] },
    { id: 't3b', category: '색소', name: '스페셜 토닝 03 추가 관리(2개)', price: 176 * W, items: [] },
    { id: 't4', category: '색소', name: '스페셜 토닝 04', price: 154 * W, items: [] },
    { id: 't4a', category: '색소', name: '스페셜 토닝 04 추가 관리(1개)', price: 165 * W, items: [] },
    { id: 't4b', category: '색소', name: '스페셜 토닝 04 추가 관리(2개)', price: 176 * W, items: [] },
  ];
  const sets = L.toneSets(progs);
  assert.deepEqual(sets.map(t => t.label), ['스페셜 토닝 3', '스페셜 토닝 4']); // 1·2는 추가 치료 없음
  for (const t of sets) {
    assert.deepEqual([[0, 0], [1, 0], [0, 1], [1, 1]].map(([l, c]) => L.tonePrice(t, { lentigo: !!l, co2: !!c }) / W), [154, 165, 165, 176]);
  }
  assert.equal(L.toneOf(sets, 't4a').base.id, 't4');
  assert.equal(L.visitSum(progs[1].items), 5);
  assert.deepEqual(L.toneAdds({ lentigo: true, co2: true }), ['흑자 제거', '얼굴 전체 CO₂ 제거']);
});
