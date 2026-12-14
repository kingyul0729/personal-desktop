import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const out = await build({ entryPoints: ['src/app/reportPdf.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent', external: ['./vendor/htmlToImage.js'] });
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

test('user 12-13: 홈 화면 앱 PDF — 다 들어가면 그대로, 아니면 줄 사이에서 잘라 남은 자리를 채움(빈 장 줄이기)', () => {
  // 장 높이 1000: 300 → 500(합 820) → 400은 남은 자리 160이라 40% 못 채워 다음 장, 2500 긴 칸은 줄 사이(breaks)에서 잘라 이어 감
  const br = Array.from({ length: 50 }, (_, i) => (i + 1) * 50);
  const pages = m.paginate([{ h: 300 }, { h: 500 }, { h: 400 }, { h: 2500, breaks: br }], 1000, 20);
  assert.deepEqual(pages[0].map(s => [s.piece, s.y]), [[0, 0], [1, 320]]);
  assert.deepEqual(pages[1][0], { piece: 2, y: 0, from: 0, to: 400 });
  assert.deepEqual(pages[1][1], { piece: 3, y: 420, from: 0, to: 550 }); // 남은 580 중 줄 끝 550까지 채움
  assert.equal(pages.flat().filter(s => s.piece === 3).reduce((t, s) => t + (s.to - s.from), 0), 2500);
  assert.ok(pages.flat().filter(s => s.piece === 3).every(s => s.to === 2500 || br.includes(s.to))); // 줄 가운데서 안 자름
  assert.equal(pages.length, 4);
  // 자를 자리가 없는 긴 칸은 새 장에서 장 높이로 자름
  const p2 = m.paginate([{ h: 100 }, { h: 2200 }], 1000, 20);
  assert.deepEqual(p2.map(pg => pg.map(s => [s.piece, s.from, s.to])), [[[0, 0, 100]], [[1, 0, 1000]], [[1, 1000, 2000]], [[1, 2000, 2200]]]);
});

test('user 12-13: JPEG 장으로 만든 PDF는 가로 A4 장 수가 맞고 끝이 %%EOF', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = Buffer.from(m.jpegPdf([{ jpeg, w: 100, h: 141 }, { jpeg, w: 100, h: 141 }])).toString('latin1');
  assert.match(pdf, /^%PDF-1\.4/);
  assert.match(pdf, /\/Type \/Pages \/Kids \[3 0 R 6 0 R\] \/Count 2/);
  assert.equal((pdf.match(/\/MediaBox \[0 0 841\.89 595\.28\]/g) || []).length, 2);
  assert.match(pdf, /%%EOF\n$/);
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
});

test('user 12-15: 연말 시안 — newPage 칸은 늘 새 장에서 시작(①② / ③④⑤ / ⑥⑦)', () => {
  const pages = m.paginate([{ h: 200 }, { h: 300 }, { h: 100, newPage: true }, { h: 100 }, { h: 100 }, { h: 200, newPage: true }, { h: 100 }], 1000, 20);
  assert.deepEqual(pages.map(pg => pg.map(s => s.piece)), [[0, 1], [2, 3, 4], [5, 6]]);
  assert.equal(m.paginate([{ h: 100, newPage: true }], 1000, 20).length, 1); // 첫 칸이면 빈 장을 만들지 않음
});
