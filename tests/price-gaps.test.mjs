import test from 'node:test';
import assert from 'node:assert/strict';
import { priceGaps, gapKey } from '../src/app/priceGaps.ts';

const sheet = (folder, name, spots) => ({ folder, name, spots: spots.map(([label, price]) => ({ x0: 0, y0: 0, x1: 1, y1: 1, label, price })) });

test('user 12-24: 가격 점검 — 이름이 같은 가격표 가격과 프로그램 비교 금액이 다르면 목록, 원장님은 따로, 같은 가격은 한 번', () => {
  assert.equal(gapKey('스페셜 토닝 01'), gapKey('스페셜토닝 1'));
  assert.equal(gapKey('울쎄라 200샷 (대표 원장님)'), gapKey('울쎄라 200샷'));
  const sheets = [
    sheet('색소', '스페셜 토닝 01', [['스페셜 토닝 01', 1320000]]),
    sheet('색소', '스페셜 토닝 01', [['스페셜 토닝 01', 1320000]]),                 // 세로 그림 — 한 번만 셈
    sheet('여드름', '여드름 프로그램 4회 · 6회', [['여드름 프로그램 4회', 385000], ['여드름 프로그램 6회', 770000]]),
    sheet('리프팅', '울쎄라 리프팅 (대표 원장님)', [['울쎄라 200샷', 880000]]),
    sheet('리프팅', '울쎄라 리프팅 (부원장님)', [['울쎄라 200샷', 770000]]),
    sheet('1회 시술 단가표', '1회 시술 단가표 1', [['LDM 트리플', 165000]]),          // 단가표는 안 봄
    sheet('색소', '흑자 제거', [['흑자 제거 · 1cm 이하', 330000]]),                  // 짝 없음 — 안 셈
  ];
  const programs = [
    { category: '색소', name: '스페셜 토닝 01', price: 1320000 },
    { category: '여드름', name: '여드름 프로그램 4회', price: 385000 },
    { category: '여드름', name: '여드름 프로그램 6회', price: 715000 },                // 다름
    { category: '리프팅', name: '울쎄라 200샷 (대표 원장님)', price: 880000 },
    { category: '리프팅', name: '울쎄라 200샷 (부원장님)', price: 880000 },           // 부원장 다름
    { category: '피부관리', name: 'LDM 트리플', price: 100000 },
    { category: '색소', name: '토닝 + 비타민 관리', price: null },
  ];
  const r = priceGaps(sheets, programs);
  assert.equal(r.compared, 5);
  assert.deepEqual(r.gaps.map(g => [g.label, g.doc, g.sheetPrice, g.programPrices]), [
    ['여드름 프로그램 6회', '', 770000, [715000]],
    ['울쎄라 200샷', 'sub', 770000, [880000]],
  ]);
});
