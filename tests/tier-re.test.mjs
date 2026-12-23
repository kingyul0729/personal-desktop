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

test('user 12-14: 여드름·색소·흉터·홍조 = 선결제권 | 재티켓팅(정가 × 0.95) 따로, 그 밖 탭은 선결제권만', () => {
  for (const t of ['여드름', '색소', '흉터', '홍조', '제모', '스킨부스터']) assert.ok(ui.RE_TABS.test(t));
  assert.ok(!ui.RE_TABS.test('문신 제거')); // 2026-12-18 사용자: 문신 제거는 재티켓팅 안 됨
  for (const t of ['리프팅', '보톡스', '필러']) assert.ok(!ui.RE_TABS.test(t));
  const on = text(ui.cmp(1760000, true));
  assert.match(on, /할인 적용 금액 비교/);
  assert.match(on, /양볼 176 만원 300만원 선결제권 10% 할인 158.4 만원 17.6만원 절약 .*재티켓팅 5% 할인 167.2 만원 8.8만원 절약/); // 2026-12-19: 시술 하나면 '정상가 합계' 줄 없음
  const off = text(ui.cmp(1760000, false));
  assert.match(off, /선결제권 적용 금액 비교/);
  assert.doesNotMatch(off, /재티켓팅/);
});

test('user 12-16 그림: 가운데 창 — 줄마다 [1회 | 3회]·금액, 시술 추가 버튼, 흐린 뒤판, 할인 제외만이면 중복 할인 불가', () => {
  const at = { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 };
  const a = { ...at, price: 220000, label: '눈썹 문신 · 1회' }, b = { ...at, price: 550000, label: '눈썹 문신 · 3회' }, c = { ...at, price: 220000, label: '아이라인 문신 · 1회' };
  const html = ui.cmpOf(b, [a, b, c], true);
  assert.match(html, /pb-tierback is-pop/);
  assert.match(html, /aria-pressed="true"[^>]*>3회/);
  assert.match(text(html), /시술 추가 결제 금액 눈썹 문신 .*1회 3회 55 만원 300만원 선결제권/); // 2026-12-19: '시술 추가 | 결제 금액'은 제목 줄 오른쪽
  const one = text(ui.cmpOf(c, [a, b, c], true));
  assert.match(one, /^할인 적용 금액 비교 시술 추가 결제 금액 아이라인 문신 .*22 만원/);
  const no = text(ui.cmpOf({ ...at, price: 550000, label: '벨로테로 리바이브 2cc · 1회 · 리프팅 고객', blocked: true }, [], false));
  assert.match(no, /벨로테로 리바이브 2cc · 1회 · 리프팅 고객 55 만원 선결제권 중복 할인 불가/);
  assert.doesNotMatch(no, /300만원 선결제권/);
});
