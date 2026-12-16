import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server.browser';
      import { TierCompare, RE_TABS } from './src/app/components/FileExplorer';
      export { RE_TABS };
      export const cmp = (price, re) => { const spot = { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2, price, label: '양볼' }; return renderToStaticMarkup(React.createElement(TierCompare, { spot, spots: [spot], re, onClose: () => {} })); };
      export const cmpOf = (spot, spots, re) => renderToStaticMarkup(React.createElement(TierCompare, { spot, spots, re, onClose: () => {} }));
    `,
    resolveDir: process.cwd(), loader: 'tsx', sourcefile: 'tier-entry.tsx',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
});
const ui = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('user 12-14: 여드름·색소·흉터·홍조 계산기 창 = 선결제권 | 재시술(정가 × 0.95) 따로, 그 밖 탭은 선결제권만', () => {
  for (const t of ['여드름', '색소', '흉터', '홍조']) assert.ok(ui.RE_TABS.test(t));
  for (const t of ['리프팅', '스킨부스터', '보톡스', '필러', '제모']) assert.ok(!ui.RE_TABS.test(t));
  const on = text(ui.cmp(1760000, true));
  assert.match(on, /할인 적용가 비교/);
  assert.match(on, /정상가 176만원 300만원권 158.4만원 10% 17.6만원 할인 .*재티켓팅 167.2만원 5% 8.8만원 할인/);
  const off = text(ui.cmp(1760000, false));
  assert.match(off, /선결제권 적용가 비교/);
  assert.doesNotMatch(off, /재티켓팅|절감/);
});

test('user 12-16: 회수만 다른 가격은 위 [1회 | 3회], 할인 제외 가격은 중복 할인 불가만, 바깥 누르면 닫히는 어두운 뒤판', () => {
  const at = { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 };
  const a = { ...at, price: 220000, label: '눈썹 문신 · 1회' }, b = { ...at, price: 550000, label: '눈썹 문신 · 3회' }, c = { ...at, price: 220000, label: '아이라인 문신 · 1회' };
  const html = ui.cmpOf(b, [a, b, c], true);
  assert.match(html, /pb-tierback/);
  assert.match(text(html), /^1회 3회 /);
  assert.match(html, /aria-pressed="true"[^>]*>3회/);
  assert.match(text(html), /정상가 55만원/);
  const one = text(ui.cmpOf(c, [a, b, c], true));
  assert.match(one, /^할인 적용가 비교 아이라인 문신 · 1회/);
  const no = text(ui.cmpOf({ ...at, price: 550000, label: '벨로테로 리바이브 2cc · 1회 · 리프팅 고객', blocked: true }, [], false));
  assert.match(no, /적용가 55만원 선결제권 중복 할인 불가/);
  assert.doesNotMatch(no, /300만원권/);
});
