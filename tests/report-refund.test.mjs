import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server.browser';
      import { MonthReport, YearReport, managedSum } from './src/app/components/inventory/StockReport';
      export { managedSum };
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

test('user 11-29: 지출 합계 = 결제 − 그 달 환급 입금, 환급 입금은 따로 칸 (월말·연말)', () => {
  const m = text(ui.month(rep('2026-11', 1850000, 144001), rep('2026-10', 1620000)));
  assert.match(m, /지출 합계 1,705,999원/);
  assert.match(m, /환급 입금 144,001원/);
  assert.doesNotMatch(m, /결제 1,850,000원/);
  assert.doesNotMatch(text(ui.month(rep('2026-10', 1620000), rep('2026-09', 1000000))), /환급 입금/);
  const y = text(ui.year([rep('2026-10', 1620000), rep('2026-11', 1850000, 144001)]));
  assert.match(y, /연간 지출 합계 3,325,999원/);
  assert.match(y, /환급 입금 144,001원/);
  assert.match(y, /11월 1,705,999원 −144,001원/);
  assert.doesNotMatch(text(ui.year([rep('2026-10', 1620000)])), /환급/);
});

test('user 11-29: 연말 총 피부관리 인원은 예약표 집계 맨 아래 줄로 (예약표 없으면 확인 내용 칸 그대로)', () => {
  const m = [{ ...rep('2026-10', 1000), patients: 400 }, { ...rep('2026-11', 1000), patients: 553 }];
  const withBook = text(ui.year(m, { book: [{ count: 163, cancelled: 17 }], day_book: [{ count: 2, cancelled: 0 }], day_care: [{ count: 9, cancelled: 0 }] }));
  assert.match(withBook, /예약취소 17명 총 피부관리 인원 953명/);
  assert.equal(withBook.match(/총 피부관리 인원 953명/g).length, 1);
  assert.match(text(ui.year(m)), /확인 내용.*총 피부관리 인원 953명/);
});

test('user 11-29: 연간 지출 합계 작년 비교 (2025 5~12월은 금액만), 월말은 작년 같은 달 기록이 있을 때만', () => {
  const m = [rep('2026-10', 1000000), rep('2026-11', 2000000)];
  const part = text(ui.year(m, null, { year: '2025', amount: 6873694, range: '5~12월' }));
  assert.match(part, /연간 지출 합계 3,000,000원 2025년 5~12월 6,873,694원/);
  assert.doesNotMatch(part, /−3,873,694원/);
  assert.match(text(ui.year(m, null, { year: '2025', amount: 2500000, range: null })), /2025년 2,500,000원 \+500,000원/);
  assert.doesNotMatch(text(ui.year(m)), /2025년/);
  const a = rep('2027-11', 1800000), b = rep('2027-10', 1500000);
  assert.match(text(ui.month(a, b, rep('2026-11', 2000000))), /지출 합계 1,800,000원 작년 11월 2,000,000원 −200,000원/);
  assert.match(text(ui.month(a, b)), /지출 합계 1,800,000원 일반 구매/); // 만 읽기·지난달 비교 없음
  const t = text(ui.month({ ...a, bal_refund: 144001 }, b, { ...rep('2026-11', 0), payments: [{}] }));
  assert.doesNotMatch(t, /작년/); // 작년 같은 달 지출 0원이면 안 보임
  assert.match(t, /입고 건수 1건 거래명세서 미등록 0건 환급 입금 144,001원 2 재고/); // 세 칸은 지난달 비교 없음
  assert.match(t, /일반 구매 1,800,000원 10월 1,500,000원/); // 다른 칸은 그대로
  assert.doesNotMatch(text(ui.month(a, b, rep('2026-11', 0))), /작년/);
});

test('user 11-30: 총 피부관리 인원 = 성과표 관리 수 합', async () => {
  assert.equal(ui.managedSum([{ total_managed: 58 }, { total_managed: 45 }, { total_managed: 34 }, { total_managed: 42 }, { total_managed: 35 }, { total_managed: null }]), 214);
});
