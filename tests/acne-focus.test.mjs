import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = join(mkdtempSync(join(tmpdir(), 'acne-')), 'm.mjs');
const r = await build({ entryPoints: ['src/app/acneFocus.ts'], bundle: true, format: 'esm', write: false });
writeFileSync(out, r.outputFiles[0].text);
const A = await import(pathToFileURL(out).href);

// 사용자 문서의 계산 검증 예시(테스트 숫자만 — 실제 금액은 등록 자료)
const list = [
  { id: 'a4', name: '여드름 프로그램 4회', price: 385000, items: [{ name: '압출 + 스케일링', qty: 2 }, { name: '압출 + 진정관리', qty: 2 }] },
  { id: 'a6', name: '여드름 프로그램 6회', price: 770000, items: [{ name: '압출 + 카프리 레이저 + 스케일링', qty: 3 }, { name: '압출 + 진정관리', qty: 3 }] },
  { id: 'a8', name: '여드름 프로그램 8회', price: 990000, items: [{ name: '맞춤 레이저', qty: 8 }] },
  { id: 'cw', name: '여드름 프로그램 4회 + 카프리 레이저 2회 (전체)', price: 605000, items: [{ name: '압출 + 스케일링', qty: 2 }, { name: '카프리 레이저 (전체)', qty: 2 }] },
  { id: 'cp', name: '여드름 프로그램 4회 + 카프리 레이저 2회 (부분)', price: 561000, items: [{ name: '압출 + 스케일링', qty: 2 }, { name: '카프리 레이저 (부분)', qty: 2 }] },
];

test('user 12-18: 여드름 4주·6주 — 등록 자료에서 짝·카프리 추가 금액, 최종 = 기본 + 고른 것 하나', () => {
  const s = A.acneSet(list);
  assert.equal(s.a4.id, 'a4'); assert.equal(s.a6.id, 'a6');
  assert.deepEqual(s.adds, [{ opt: 'none', won: 0, label: '추가 없음' }, { opt: 'part', won: 176000, label: '부분 2회' }, { opt: 'whole', won: 220000, label: '전체 2회' }]);
  assert.equal(A.acneFinal(s, 'none'), 385000);
  assert.equal(A.acneFinal(s, 'part'), 561000);
  assert.equal(A.acneFinal(s, 'whole'), 605000);
  // 여러 번 바꿔도 늘 기본에서 다시(누적 없음)
  let v; for (const o of ['part', 'whole', 'part', 'whole', 'none', 'whole']) v = A.acneFinal(s, o);
  assert.equal(v, 605000);
  assert.equal(s.a4.price, 385000); // 등록 금액 그대로
  assert.deepEqual(A.acneCounts(s.a4.items), { visits: 4, scaling: 2, calm: 2, capri: 0 });
  assert.deepEqual(A.acneCounts(s.a6.items), { visits: 6, scaling: 3, calm: 3, capri: 3 });
  assert.equal(A.isAcne4(list[3]), false);
  assert.equal(A.isAcne6(list[2]), false);
});
test('user 12-18: 카프리 4회가 없거나 4회·6회가 없으면', () => {
  assert.deepEqual(A.acneSet(list.slice(0, 3)).adds.map(x => x.opt), ['none']);
  assert.equal(A.acneSet(list.filter(p => p.id !== 'a6')), null);
});
