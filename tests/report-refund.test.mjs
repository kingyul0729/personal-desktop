import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server.browser';
      import { MonthReport, YearReport, VendorShare, burnOf, managedSum } from './src/app/components/inventory/StockReport';
      export { managedSum, burnOf };
      export const share = (list, total) => renderToStaticMarkup(React.createElement(VendorShare, { list, total }));
      export const month = (a, b, ly) => renderToStaticMarkup(React.createElement(MonthReport, { a, b, ly }));
      export const year = (months, book, prev) => renderToStaticMarkup(React.createElement(YearReport, { year: '2026', months, book, prev }));
    `,
    resolveDir: process.cwd(), loader: 'tsx', sourcefile: 'report-entry.tsx',
  },
  bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic', logLevel: 'silent', loader: { '.css': 'empty' },
});
const ui = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const rep = (month, spend, refund = 0) => ({ month, spend_total: spend, spend_general: spend, spend_prepaid: 0, in_count: 1, no_invoice: 0, no_amount: 0, patients: 0, open_days: 0, usage: [], bal_refund: refund });

test('user 12-12: 총 구매금액 = 산 금액(환급 입금은 빼지 않고 따로 칸) — 월말·연말 (11-29 지출 합계 규칙 대체)', () => {
  const m = text(ui.month(rep('2026-11', 1850000, 144001), rep('2026-10', 1620000)));
  assert.match(m, /총 구매금액 1,850,000원/);
  assert.match(m, /환급 입금 144,001원/);
  assert.match(text(ui.month(rep('2026-10', 1620000), rep('2026-09', 1000000))), /환급 입금 0원/);
  const y = text(ui.year([rep('2026-10', 1620000), rep('2026-11', 1850000, 144001)]));
  assert.match(y, /연간 총 구매금액 3,470,000원/);
  assert.match(y, /환급 입금 144,001원/);
});

test('user 12-12: 연말 피부관리 인원은 결산 요약 운영 현황에 (예약표 집계는 예약 유형만)', () => {
  const m = [{ ...rep('2026-10', 1000), patients: 400 }, { ...rep('2026-11', 1000), patients: 553 }];
  const withBook = text(ui.year(m, { book: [{ count: 163, cancelled: 17 }], day_book: [{ count: 2, cancelled: 0 }], day_care: [{ count: 9, cancelled: 0 }] }));
  assert.match(withBook, /피부관리 인원 953명/);
  assert.match(withBook, /예약취소 17명/);
});

test('user 11-29·12-12: 연간 총 구매금액 작년 비교 (2025 5~12월은 금액만), 월말은 작년 같은 달 기록이 있을 때만', () => {
  const m = [rep('2026-10', 1000000), rep('2026-11', 2000000)];
  const part = text(ui.year(m, null, { year: '2025', amount: 6873694, range: '5~12월' }));
  assert.match(part, /연간 총 구매금액 3,000,000원 2025년 5~12월 6,873,694원/);
  assert.doesNotMatch(part, /−3,873,694원/);
  assert.match(text(ui.year(m, null, { year: '2025', amount: 2500000, range: null })), /2025년 2,500,000원 \+500,000원/);
  assert.doesNotMatch(text(ui.year(m)), /2025년/);
  const a = { ...rep('2027-11', 1800000), as_of: '2027-11-30' }, b = rep('2027-10', 1500000);
  assert.match(text(ui.month(a, b, rep('2026-11', 2000000))), /총 구매금액 1,800,000원 작년 11월 2,000,000원 −200,000원/);
  assert.doesNotMatch(text(ui.month(a, b, rep('2026-11', 0))), /작년/); // 작년 같은 달 0원이면 안 보임
  assert.match(text(ui.month(a, b)), /일반 구매 1,800,000원 10월 1,500,000원 \+300,000원/); // 일반 구매 전월 비교는 그대로
});

test('user 11-30: 총 피부관리 인원 = 성과표 관리 수 합', async () => {
  assert.equal(ui.managedSum([{ total_managed: 58 }, { total_managed: 45 }, { total_managed: 34 }, { total_managed: 42 }, { total_managed: 35 }, { total_managed: null }]), 214);
});

test('user 12-12: 업체별 구매 비중 — 금액 큰 업체부터 · 비중 = 업체 ÷ 합계 · 팀장 결제 제외 · 합계가 총 구매금액과 다르면 집계 확인 필요', () => {
  const list = [{ name: '나', amount: 250000, leader: false }, { name: '가', amount: 750000, leader: false }, { name: '팀', amount: 90000, leader: true }, { name: '영', amount: 0, leader: false }];
  const t = text(ui.share(list, 1000000));
  assert.match(t, /총 구매금액 1,000,000원 가 750,000원 75% 나 250,000원 25%/);
  assert.doesNotMatch(t, /팀|영|집계 확인/);
  assert.match(text(ui.share(list, 1100000)), /100,000원 차이 · 집계 확인 필요/);
  const many = Array.from({ length: 8 }, (_, i) => ({ name: `업체${i + 1}`, amount: 800 - i * 50, leader: false }));
  assert.equal((ui.share(many, many.reduce((a, v) => a + v.amount, 0)).match(/<circle/g) || []).length, 1 + 7); // 바탕 + 6색 + 기타 하나
});

test('user 12-12: 소진율 = 연간 사용량 ÷ (연초 원내 재고 + 연간 원내 입고량) — 분모 0·연초 재고 마이너스는 확인 불가, 100% 넘어도 그대로', () => {
  const use = [{ id: 1, opening: 290, in_qty: 900, used: 900 }, { id: 2, opening: 0, in_qty: 0, used: 0 }, { id: 3, opening: -5, in_qty: 400, used: 480 }, { id: 4, opening: 10, in_qty: 10, used: 30 }];
  assert.equal(ui.burnOf(use, 1), 75.6);
  assert.equal(ui.burnOf(use, 2), null);
  assert.equal(ui.burnOf(use, 3), null);
  assert.equal(ui.burnOf(use, 4), 150);
  assert.equal(ui.burnOf(use, 9), null);
  assert.equal(ui.burnOf(null, 1), null);
});
