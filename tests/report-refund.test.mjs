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
      export const monthD = (a, b) => renderToStaticMarkup(React.createElement(MonthReport, { a, b, detail: true }));
      export const monthT = (a, team) => renderToStaticMarkup(React.createElement(MonthReport, { a, b: null, team, today: '2026-12-31' }));
      export const monthBook = (a, book) => renderToStaticMarkup(React.createElement(MonthReport, { a, b: null, book }));
      export const year = (months, book, buy, today, use) => renderToStaticMarkup(React.createElement(YearReport, { year: '2026', months, book, buy, today, use }));
      export const yearP = (months, perf, today) => renderToStaticMarkup(React.createElement(YearReport, { year: '2026', months, perf, today }));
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
  assert.match(y, /연간 총 구매금액 3,470,000 ?원/);
  assert.doesNotMatch(y.split('전년도 대비')[0], /환급 입금|일반 구매|선결제 신규 구매/); // 2026-12-12 밤: 결산 요약은 3칸만(세부는 다른 영역)
});

test('user 12-31: 월말 예약표 집계 · 연말 운영 계획은 보고서에서 뺌, 나머지 칸 번호는 이어짐', () => {
  const book = { book: [{ count: 163, cancelled: 17 }], day_book: [{ count: 2, cancelled: 0 }], day_care: [{ count: 9, cancelled: 0 }] };
  const m = text(ui.monthBook(rep('2026-12', 1000), book));
  assert.doesNotMatch(m, /예약표 집계|예약취소|당일예약/);
  assert.match(m, /1 월간 결산 요약.*2 직원 근태·관리 실적.*3 재고·사용량 현황.*4 마감 확인사항/);
  const y = text(ui.year([rep('2026-12', 1000)]));
  assert.doesNotMatch(y, /운영 계획|이월 업무|미작성/);
  assert.match(y, /5 연간 입고·결제 내역/);
});

test('user 12-31: 월말 결산 요약 아래 설명 글(집계 기준) 없음 — 숫자와 맨 아래 출력 줄은 그대로', () => {
  const m = text(ui.monthBook(rep('2026-12', 1000), {}));
  assert.doesNotMatch(m, /총 구매금액 =|기록일수 =|관리 인원 =|사용량 = 이달/);
  assert.doesNotMatch(m, /집계 기준(?!일)/);
  assert.match(m, /관리 인원.*기록일수.*입고 건수/);
  assert.match(m, /집계 기준일/);
});

test('user 12-12: 연말 피부관리 인원은 결산 요약 운영 현황에 · 12-31: 연말에 예약표 집계 없음', () => {
  const m = [{ ...rep('2026-10', 1000), patients: 400 }, { ...rep('2026-11', 1000), patients: 553 }];
  const y = text(ui.year(m, { book: [{ count: 163, cancelled: 17 }], day_book: [{ count: 2, cancelled: 0 }], day_care: [{ count: 9, cancelled: 0 }] }));
  assert.match(y, /피부관리 인원 953 ?명/);
  assert.doesNotMatch(y, /예약표 집계|예약취소|당일예약|신환/);
});

test('user 12-12 밤: 결산 요약 안 전년도 대비 — 등록된 2025 합계(5~12월)를 쓰고 2026은 같은 5~12월, 연말 전이면 기간 상이 · 참고용 중간 집계', () => {
  const m = [rep('2026-04', 900000), rep('2026-05', 1000000), rep('2026-11', 2000000)].map(r => r); // 4월은 비교 기간 밖
  const mm = Array.from({ length: 12 }, (_, i) => m.find(r => r.month === `2026-${String(i + 1).padStart(2, '0')}`) || rep(`2026-${String(i + 1).padStart(2, '0')}`, 0));
  const empty = Array.from({ length: 12 }, (_, i) => ({ month: `2025-${String(i + 1).padStart(2, '0')}`, general: 0, prepaid: 0, total: 0 }));
  const sum = { amount: 6873694, from: 4, to: 11 };
  const done = text(ui.year(mm, null, { prev: empty, cut: null, sum }, '2027-01-05'));
  assert.match(done, /전년도 대비 구매 현황 2025년 구매금액 6,873,694원 2026년 구매금액 3,000,000원 전년 대비 −3,873,694원 56\.4% 감소/);
  assert.doesNotMatch(done, /상이/);
  assert.doesNotMatch(done.split('전년도 대비')[0], /6,873,694/); // 연간 총 구매금액 아래 중복 표시 없음
  const mid = text(ui.year(mm, null, { prev: empty, cut: null, sum }, '2026-12-12'));
  assert.doesNotMatch(mid, /비교 기간/);
  // 2025 1~4월 상세 기록을 더하면 기간이 1월부터, 5~12월 합계에 같은 기간 상세가 들어와도 두 번 안 더함
  const more = empty.map((r, i) => (i === 1 ? { ...r, general: 200000, total: 200000 } : i === 6 ? { ...r, general: 999, total: 999 } : r));
  assert.match(text(ui.year(mm, null, { prev: more, cut: null, sum }, '2027-01-05')), /전년도 대비 구매 현황 2025년 구매금액 7,073,694원 2026년 구매금액 3,900,000원/);
  assert.match(text(ui.year(mm, null, null, '2027-01-05')), /전년도 대비 구매 현황 비교 자료 없음/);
  assert.match(text(ui.year(mm, null, 'fail', '2027-01-05')), /전년도 대비 구매 현황 조회 실패/);
});

test('user 11-29: 월말은 작년 같은 달 기록이 있을 때만 비교', () => {
  const a = { ...rep('2027-11', 1800000), as_of: '2027-11-30' }, b = rep('2027-10', 1500000);
  assert.match(text(ui.month(a, b, rep('2026-11', 2000000))), /총 구매금액 1,800,000원 작년 11월 대비 −200,000원/);
  assert.doesNotMatch(text(ui.month(a, b, rep('2026-11', 0))), /작년/); // 작년 같은 달 0원이면 안 보임
  assert.match(text(ui.month(a, b)), /일반 구매 1,800,000원 10월 대비 \+300,000원/); // 일반 구매 전월 비교는 그대로
});

test('user 12-25: 연말 ① 피부관리 인원 = 1~12월 성과표 관리 수 합 — ④ 직원별 총 관리 수 합계와 같음(10월 이전도 일일재고 인원 안 씀)', () => {
  const mo = (i) => `2026-${String(i + 1).padStart(2, '0')}`;
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(mo(i), 1000), patients: i === 9 ? 400 : i === 10 ? 553 : 0 }));
  const perf = Array.from({ length: 12 }, (_, i) => (i === 9 ? [{ id: 1, name: '가', total_managed: 300, work_days: 20 }, { id: 2, name: '나', total_managed: 150, work_days: 18 }]
    : i === 10 ? [{ id: 1, name: '가', total_managed: 300, work_days: 20 }, { id: 2, name: '나', total_managed: 260, work_days: 19 }]
    : [{ id: 1, name: '가', total_managed: 0 }, { id: 2, name: '나', total_managed: null }]));
  const t = text(ui.yearP(months, perf, '2027-01-05'));
  assert.match(t, /피부관리 인원 1,010 ?명/); // 10월 450 + 11월 560 (일일재고 400 + 553 = 953 아님)
  assert.match(t, /합계·평균 1,010/);
  const fail = perf.map((p, i) => (i === 9 ? null : p)); // 성과를 못 받은 달은 일일재고로 채우지 않음
  assert.match(text(ui.yearP(months, fail, '2027-01-05')), /피부관리 인원 560 ?명/);
});

test('user 12-31: 연말 ① 피부관리 인원 = 성과표·예약표 관리 수 + 팀장이 근무하지 않은 날의 재고체크 인원 — ④ 직원 관리 실적은 성과표 그대로', () => {
  const mo = (i) => `2026-${String(i + 1).padStart(2, '0')}`;
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(mo(i), 1000), patients: 0, off_patients: i === 9 ? 30 : i === 10 ? 45 : 0, off_days: i === 9 ? 3 : i === 10 ? 5 : 0 }));
  const perf = Array.from({ length: 12 }, (_, i) => (i === 9 ? [{ id: 1, name: '가', total_managed: 300 }, { id: 2, name: '나', total_managed: 150 }]
    : i === 10 ? [{ id: 1, name: '가', total_managed: 300 }, { id: 2, name: '나', total_managed: 260 }] : [{ id: 1, name: '가', total_managed: 0 }]));
  const t = text(ui.yearP(months, perf, '2027-01-05'));
  assert.match(t, /피부관리 인원 1,085 ?명/); // 성과표 1,010 + 재고체크 30 + 45
  assert.match(t, /합계·평균 1,010/);       // 직원별 관리 실적은 성과표만
  const off = months.map((m, i) => (i === 10 ? { ...m, off_patients: null, off_days: null } : m)); // 재고체크를 못 받은 달은 확인 불가로 빠짐
  assert.match(text(ui.yearP(off, perf, '2027-01-05')), /피부관리 인원 480 ?명/);
});

test('user 12-31: 월말 관리 인원·기록일수도 성과표 + 팀장이 근무하지 않은 날의 재고체크 인원', () => {
  const a = { ...rep('2026-11', 1000), patients: 0, off_patients: 45, off_days: 5 };
  const team = [{ id: 1, name: '가', total_managed: 300, mg_dates: ['2026-11-02', '2026-11-04'] }, { id: 2, name: '나', total_managed: 260, mg_dates: ['2026-11-02'] }];
  const t = text(ui.monthT(a, team));
  assert.match(t, /관리 인원 605 ?명/); // 300 + 260 + 45
  assert.match(t, /기록일수 7 ?일/);    // 성과표 2일 + 재고체크 5일
});

test('user 11-30: 총 피부관리 인원 = 성과표 관리 수 합', async () => {
  assert.equal(ui.managedSum([{ total_managed: 58 }, { total_managed: 45 }, { total_managed: 34 }, { total_managed: 42 }, { total_managed: 35 }, { total_managed: null }]), 214);
});

test('user 12-12: 업체별 구매 비중 — 금액 큰 업체부터 · 비중 = 업체 ÷ 합계 · 팀장 결제 제외 · 합계가 총 구매금액과 다르면 집계 확인 필요', () => {
  const list = [{ name: '나', amount: 250000, leader: false }, { name: '가', amount: 750000, leader: false }, { name: '팀', amount: 90000, leader: true }, { name: '영', amount: 0, leader: false }];
  const t = text(ui.share(list, 1000000));
  assert.match(t, /총 구매금액 1,000,000원 업체명 구매금액 비중 가 750,000원 75% 나 250,000원 25%/);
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

test('user 12-12 밤: 연간 입고·결제 — 업체 잔액으로 낸 구매는 구매 금액 · 잔액 차감 · 결제금액으로 보임(환급만 보이지 않게)', () => {
  const pay = (bal, refund) => ({ vendor_id: 9, name: '테스트업체', company: null, payment_method: '계좌입금', timing: 'order', when: '', amount: 0, bal_used: bal, bal_reason: '중복 결제', status: '잔액 차감', refunds: refund ? [{ date: '2026-11-19', amount: refund }] : [], lines: [{ date: '2026-11-06', item: '품목', qty: 2, unit: 'ea', note: null }] });
  const y = text(ui.year([{ ...rep('2026-05', 0), payments: [pay(54543, 0)] }, { ...rep('2026-11', 0), payments: [pay(130906, 144001)] }]));
  const row = y.split('연간 입고·결제 내역')[1];
  assert.match(row, /테스트업체 계좌입금 구매 금액 185,449 중복 결제 잔액 차감 −185,449 0 업체 잔액으로 결제 — 144,001/); // 2026-12-13: 단위 '원'은 영역 머리에 한 번
});

test('user 12-12 밤: 연말 월별 운영 비교에 기록일수 칸 없음 · 연간 입고·결제에 명세서 미등록 칸 없음', () => {
  const pay = { vendor_id: 1, name: '업체', company: null, payment_method: '카드결제', timing: 'order', when: '', amount: 1000, status: '결제 완료', lines: [{ date: '2026-11-06', item: '품목', qty: 1, unit: 'ea', note: null, invoice: 'missing' }] };
  const y = text(ui.year([{ ...rep('2026-11', 1000), payments: [pay] }]));
  const months = y.split('월별 운영 비교')[1].split('업체별 연간 구매 비중')[0];
  assert.doesNotMatch(months, /기록일수/);
  assert.match(months, /월 일반 구매 선결제 구매 총 구매금액/);
  const six = y.split('연간 입고·결제 내역')[1].split('월별·업체별 상세')[0];
  assert.doesNotMatch(six, /명세서 미등록/);
});

test('user 12-13: 월말 결산 요약 — 두 묶음 소제목, 명세서 미등록은 있을 때만 아래 한 줄, 기준이 다르면 관리 인원 비교 없음', () => {
  const a = { ...rep('2026-11', 615000), no_invoice: 1 }, b = rep('2026-10', 598000);
  const m = text(ui.month(a, b));
  assert.match(m, /구매 및 결제 현황 총 구매금액 615,000원/);
  assert.match(m, /피부팀 운영 실적 관리 인원/);
  assert.match(m, /거래명세서 미등록 1건/);
  assert.doesNotMatch(m, /기준 다름/);
  assert.doesNotMatch(text(ui.month({ ...a, no_invoice: 0 }, b)), /거래명세서 미등록/);
});

test('user 12-13: 연말 정돈 — 업체 비중은 2번과 같은 번호를 다시 달지 않음 · 직원 표 단위는 머리에 한 번 · 결제 내역 단위: 원', () => {
  const pay = { vendor_id: 1, name: '업체', company: null, payment_method: '카드결제', timing: 'order', when: '', amount: 1000, status: '결제 완료', lines: [] };
  const html = ui.year([{ ...rep('2026-11', 1000), payments: [pay] }]);
  assert.equal((html.match(/<i>2<\/i>/g) || []).length, 1);
  const y = text(html);
  assert.match(y, /연간 입고·결제 내역 거래 업체 1곳 · 단위: 원/);
  assert.doesNotMatch(y, /잔여연차\(현재 기준\)/);
});

test('user 12-13: 연말 ⑤ 연간 사용량 = 사용 기록 직접 합 · 월별 합계와 다르면 확인 필요 · 하루 평균은 처음 쓴 달부터 영업일(안 쓴 달 포함) · 사용량 검증 칸', () => {
  const u = used => [{ id: 7, name: '시트팩', stock_unit: 'ea', used, per_day: null }];
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(`2026-${String(i + 1).padStart(2, '0')}`, 0), open_days: 20, usage: i === 9 ? u(100) : i === 11 ? u(60) : [] }));
  const ok = text(ui.year(months, null, null, '2026-12-31', [{ id: 7, opening: 0, in_qty: 300, used: 160, has_before: true, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 0, 60], rows: 30, flags: [] }]));
  const five = ok.split('연간 재고·사용량')[1];
  assert.match(five, /시트팩 ea 160 3/); // 160 ÷ (10~12월 60일) = 2.67 → 개 단위라 정수(2026-12-23 사용자 표시 기준) — 예전엔 쓴 달 40일로 4
  assert.doesNotMatch(five, /집계 확인 필요|달별 사용량/); // 이상 없으면 검증 줄도 안 보임
  const bad = text(ui.year(months, null, null, '2026-12-31', [{ id: 7, opening: 0, in_qty: 300, used: 170, has_before: true, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 110, 0, 60], rows: 31,
    flags: [{ kind: 'dup', date: '2026-10-05', qty: 20, n: 2, daily: true }] }]));
  assert.match(bad, /시트팩 ea 170 /);
  assert.doesNotMatch(bad, /월별 합계 160 · 확인 필요/); // 표 칸에는 검증 글자 없음
  assert.match(bad, /집계 확인 필요 1품목/);
  assert.match(ui.year(months, null, null, '2026-12-31', [{ id: 7, opening: 0, in_qty: 300, used: 170, has_before: true, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 110, 0, 60], rows: 31, flags: [] }]), /<details class="rp-fold rp-fold-keep rp-usefold iv-noprint">/); // 인쇄·PDF에서 빠짐
  assert.match(bad, /합계 차이 · 중복 의심 1/);
  assert.match(bad, /시트팩 중복 의심 10\/5 · 같은 마감일 사용 기록 2줄 · 합 20/);
});

test('user 12-25 문서: 연말 ⑤ 첫 해 품목(기초 0 적용)은 표 아래 공통 안내 한 줄만 · 월별 합계와 달라도 확인 필요 아님 · 배지·기간 글자 없음 · 이월만 있으면 안내 없음', () => {
  const u = used => [{ id: 7, name: '시트팩', stock_unit: 'ea', used, per_day: null }];
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(`2026-${String(i + 1).padStart(2, '0')}`, 0), open_days: 20, usage: i === 9 ? u(100) : [] }));
  const NOTE = '사용량은 거래명세서 및 재고 기록을 기준으로 산출하였으며, 미확인 기초 재고는 0으로 적용하였습니다.';
  const first = { id: 7, name: '시트팩', stock_unit: 'ea', mode: 'first', est: true, since: '2026-06-01', opening: 0, in_qty: 800, used: 680, has_before: false, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 0, 0], rows: 3, flags: [], checks: [] };
  const five = text(ui.year(months, null, null, '2026-12-31', [first])).split('연간 재고·사용량')[1];
  assert.match(five, /시트팩 ea 680 /);
  assert.ok(five.includes(NOTE));
  assert.doesNotMatch(five, /집계 확인 필요|6\/1부터|추정|기초 재고 미확인/);
  const carry = text(ui.year(months, null, null, '2026-12-31', [{ ...first, mode: 'carry', est: false, used: 100 }]));
  assert.ok(!carry.includes(NOTE));
  const neg = text(ui.year(months, null, null, '2026-12-31', [{ ...first, est: false, used: null, checks: [{ kind: 'pre_neg', date: '2026-06-01', qty: -45 }] }]));
  assert.match(neg, /집계 확인 필요 1품목/);
  assert.match(neg, /첫 조사 이전 사용량 음수/);
  const negFive = neg.split('연간 재고·사용량')[1];
  assert.match(negFive, /시트팩 ea — — /); // 사용량·하루 평균 모두 '—'
  assert.ok(negFive.includes('‘—’는 사용량을 산정할 수 없는 품목입니다.'));
  assert.ok(!negFive.includes(NOTE)); // 0 가정을 실제로 적용한 품목이 없으면 그 안내는 없음
  assert.ok(!five.includes('‘—’는'));
});

test('user 12-14: 연말 ⑤ 소진율 칸·② 월평균 줄 없음 (계산 함수는 남음)', () => {
  const u = [{ id: 7, name: '시트팩', stock_unit: 'ea', used: 10, per_day: null }];
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(`2026-${String(i + 1).padStart(2, '0')}`, 1000), open_days: 20, usage: u }));
  const y = text(ui.year(months, null, null, '2026-12-31', [{ id: 7, opening: 10, in_qty: 300, used: 120, has_before: true, months: Array(12).fill(10), rows: 12, flags: [] }]));
  assert.doesNotMatch(y, /소진율/);
  assert.doesNotMatch(y, /월평균/);
  assert.match(y, /시트팩 ea 120 /);
});

test('user 12-25 가 · 12-31: 모델링팩 하루 평균 = 사용 인원 ÷ 같은 날 수 \'N.N명\' · 연말 연간 사용량 = 사용 인원 합 \'N명\' · 재고는 kg 그대로 (월말·연말)', () => {
  const mo = (used, people) => ({ id: 1011, name: '보관용 모델링팩', stock_unit: 'kg', used, per_day: 0.2, people });
  const a = { ...rep('2026-11', 1000), open_days: 20, usage: [mo(4, 113)] }, b = { ...rep('2026-10', 1000), open_days: 20, usage: [mo(3, null)] };
  const m = text(ui.month(a, b)).split('재고·사용량 현황')[1];
  assert.match(m, /보관용 모델링팩 명\/일 — 5\.7명/); // 10월 사용 인원 미입력 → '—'(0명 아님), 11월 113 ÷ 20 = 5.65 → 5.7명
  // 2026-12-31 사용자: 월말 '재고 상세 보기'의 당월 사용량도 사용 인원 합 'N명'(kg 아님), 원내 재고는 kg 그대로
  const md = text(ui.monthD({ ...a, stock: [{ id: 1011, name: '보관용 모델링팩', stock_unit: 'kg', hospital_stock: 15 }] }, b)).split('재고·사용량 현황')[1];
  assert.match(md, /보관용 모델링팩 명\/일 — 5\.7명 113명 15kg /);
  const mdn = text(ui.monthD({ ...a, usage: [mo(4, null)] }, b)).split('재고·사용량 현황')[1];
  assert.match(mdn, /보관용 모델링팩 명\/일 — — — /); // 사용 인원을 안 적었으면 '—'(0명 아님)
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(`2026-${String(i + 1).padStart(2, '0')}`, 0), open_days: 20, usage: i === 10 ? [mo(4, 113)] : [] }));
  const y = { id: 1011, name: '보관용 모델링팩', stock_unit: 'kg', mode: 'carry', est: false, used: 4.5, people: 300, clinic_days: 120, has_before: true, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4.5, 0], rows: 2, flags: [], checks: [] };
  const five = text(ui.year(months, null, null, '2026-12-31', [y])).split('연간 재고·사용량')[1];
  assert.match(five, /보관용 모델링팩 kg 300명 2\.5명 /); // 2026-12-31 사용자: 연간 사용량도 사용 인원 합(명), 하루 평균 300 ÷ 120 = 2.5명
  // kg 재고 흐름을 산정할 수 없거나 기초 0을 썼어도 인원 기준은 그대로, '—'·기초 0 안내·집계 확인 필요에 안 셈
  const none = text(ui.year(months, null, null, '2026-12-31', [{ ...y, used: null, est: true, checks: [{ kind: 'pre_neg', date: '2026-06-01', qty: -1 }] }])).split('연간 재고·사용량')[1];
  assert.match(none, /보관용 모델링팩 kg 300명 2\.5명 /);
  assert.doesNotMatch(none, /산정할 수 없는|기초 재고는 0|집계 확인 필요/);
  const nop = text(ui.year(months, null, null, '2026-12-31', [{ ...y, people: null }])).split('연간 재고·사용량')[1];
  assert.match(nop, /보관용 모델링팩 kg — — /); // 사용 인원을 하나도 안 적었으면 '—'(0명 아님)
});

test('user 12-25 작년 재고: 첫 조사 재고가 그 전 입고보다 많은 품목은 그날부터 센 사용량 + 작은 \'M/D부터\' · 월별 합계와 달라도 확인 필요 아님', () => {
  const months = Array.from({ length: 12 }, (_, i) => ({ ...rep(`2026-${String(i + 1).padStart(2, '0')}`, 0), open_days: 20, usage: [] }));
  const y = { id: 1004, name: '더마 리바이브 팩', stock_unit: 'sheet', mode: 'first', est: false, partial: '2026-06-01', used: 107, clinic_days: 150, has_before: false, months: Array(12).fill(0), rows: 3, flags: [], checks: [] };
  const five = text(ui.year(months, null, null, '2026-12-31', [y])).split('연간 재고·사용량')[1];
  assert.match(five, /더마 리바이브 팩 sheet 107 6\/1부터 1일에 1장 /); // 107 · 6/1부터 · 하루 평균 107 ÷ 150 = 0.7장 → 1일에 1장
  assert.doesNotMatch(five, /집계 확인 필요|‘—’는|미확인 기초 재고/);
});
