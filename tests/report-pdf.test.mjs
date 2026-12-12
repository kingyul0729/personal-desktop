import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const out = await build({ entryPoints: ['src/app/reportPdf.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent', external: ['./vendor/htmlToImage.js'] });
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

test('user 12-13: 홈 화면 앱 PDF — 칸은 장 사이에서 자르지 않고, 한 장보다 긴 칸만 잘라 이어 붙임', () => {
  const pages = m.paginate([{ h: 300 }, { h: 500 }, { h: 400 }, { h: 2500 }], 1000, 20);
  assert.equal(pages.length, 5);
  assert.deepEqual(pages[0].map(s => [s.piece, s.y]), [[0, 0], [1, 320]]); // 300 + 20 + 500 = 820
  assert.deepEqual(pages[1].map(s => [s.piece, s.y]), [[2, 0]]);
  assert.deepEqual(pages[2], [{ piece: 3, y: 0, from: 0, to: 1000 }]); // 긴 칸은 새 장에서 시작해 장마다 잘라 이어 붙임
  assert.deepEqual(pages[4], [{ piece: 3, y: 0, from: 2000, to: 2500 }]);
  assert.equal(pages.flat().filter(s => s.piece === 3).reduce((t, s) => t + (s.to - s.from), 0), 2500);
});

test('user 12-13: JPEG 장으로 만든 PDF는 A4 장 수가 맞고 끝이 %%EOF', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = Buffer.from(m.jpegPdf([{ jpeg, w: 100, h: 141 }, { jpeg, w: 100, h: 141 }])).toString('latin1');
  assert.match(pdf, /^%PDF-1\.4/);
  assert.match(pdf, /\/Type \/Pages \/Kids \[3 0 R 6 0 R\] \/Count 2/);
  assert.equal((pdf.match(/\/MediaBox \[0 0 595\.28 841\.89\]/g) || []).length, 2);
  assert.match(pdf, /%%EOF\n$/);
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
});
