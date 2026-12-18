import test from 'node:test';
import assert from 'node:assert/strict';
import { rePrice, marksOf, diffRows, skipComp, RE_EXCLUDED } from '../src/app/consultMode.ts';

const row = (name, a, b) => ({ name, a, b, same: JSON.stringify(a) === JSON.stringify(b) });
const c = (count, subs = [], add) => ({ count, subs, ...(add ? { add } : {}) });

test('user 12-10: 재등록 할인 5% — 끝자리 버리지 않고 다 받음', () => {
  assert.equal(rePrice(1320000), 1254000);
  assert.equal(rePrice(1650000), 1567500);
  assert.equal(rePrice(1234567), 1172839); // 1,172,838.65 → 올려서 원 단위
  assert.equal(rePrice(null), null);
  for (const k of ['필러', '보톡스', '이벤트', '선결제']) assert.ok(RE_EXCLUDED.has(k));
  assert.ok(!RE_EXCLUDED.has('색소'));
  assert.ok(!RE_EXCLUDED.has('제모')); // 2026-12-18 사용자: 제모도 재티켓팅(1회·부위 패키지 빼고)
});

test('user 12-10: 차이 나는 줄만 · 강조 위치(첫 등록 좌우 / 재등록 오른쪽만)', () => {
  const rows = [
    row('레블라이트 SI', c('5회'), c('5회')),
    row('피코플러스', null, c('5회')),
    row('비타민 관리', c('4회'), c('8회')),
    row('카프리 레이저', c('2회', ['부분']), c('2회', ['전체'])),
    row('스킨부스터', c('포함'), c('1회')),
  ];
  assert.deepEqual(diffRows(rows).map(r => r.name), ['피코플러스', '비타민 관리', '카프리 레이저']);
  assert.deepEqual(marksOf(rows[1], 'b', 'first'), { name: true, count: true, subs: [], add: false });
  assert.equal(marksOf(rows[1], 'a', 'first'), null);
  assert.deepEqual(marksOf(rows[2], 'a', 'first'), { name: false, count: true, subs: [], add: false });
  assert.deepEqual(marksOf(rows[3], 'b', 'first'), { name: false, count: false, subs: [true], add: false });
  // 재등록: 왼쪽(기존)은 강조 없음, 오른쪽(추천)만
  assert.deepEqual(marksOf(rows[2], 'a', 're'), { name: false, count: false, subs: [], add: false });
  assert.deepEqual(marksOf(rows[2], 'b', 're'), { name: false, count: true, subs: [], add: false });
  assert.deepEqual(marksOf(row('CO₂', c('1회'), null), 'a', 're'), { name: false, count: false, subs: [], add: false });
  // 모두 같으면 줄 없음 → 상자 숨김
  assert.equal(diffRows([rows[0], rows[4]]).length, 0);
});

test('user 12-10: 구성 생략 — 보톡스·필러·제모·스킨보톡스', () => {
  assert.ok(skipComp({ category: '보톡스', name: '사각턱' }));
  assert.ok(skipComp({ category: '제모', name: '겨드랑이' }));
  assert.ok(skipComp({ category: '스킨부스터', name: '스킨보톡스 1회' }));
  assert.ok(!skipComp({ category: '색소', name: '흑자 제거' }));
  assert.ok(!skipComp(null));
});
