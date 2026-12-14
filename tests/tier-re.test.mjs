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
      export const cmp = (price, re) => renderToStaticMarkup(React.createElement(TierCompare, { spot: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2, price, label: '양볼' }, bases: [], re, onClose: () => {} }));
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
  assert.match(on, /선결제권 300만원권 .* 할인 .*재티켓팅 재티켓팅 할인 167.2만원 8.8만원 할인 \(5%\)/);
  const off = text(ui.cmp(1760000, false));
  assert.match(off, /선결제권 적용가 비교/);
  assert.doesNotMatch(off, /재티켓팅|절감/);
});
