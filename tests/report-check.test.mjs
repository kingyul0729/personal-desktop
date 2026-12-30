import test from 'node:test';
import assert from 'node:assert/strict';
import { recordDays, managedOf, designatedOf, hoursOf, perDay, comparePeriod, reportState, monthChecks, tasksFor, tasksForYear } from '../src/app/reportCheck.ts';

test('user 12-12: 기록일수·관리 인원 — 10월까지 예전 기준, 11월부터 성과표, 못 받으면 0이 아니라 null', () => {
  const perf = [{ id: 1, name: '가', mg_dates: ['2026-11-03', '2026-11-04'], total_managed: 9, total_designated: null, total_hours: 18 }, { id: 2, name: '나', mg_dates: ['2026-11-03'], total_managed: 4, total_designated: 2, total_hours: 9 }];
  assert.equal(recordDays('2026-11', 20, perf), 2);            // 같은 날 두 명 = 1일
  assert.equal(recordDays('2026-10', 21, perf), 21);           // 10월은 일일재고 기준 그대로
  assert.equal(recordDays('2026-11', 20, null), null);         // 조회 실패
  assert.equal(managedOf('2026-11', 999, perf), 13); assert.equal(managedOf('2026-10', 250, perf), 250); assert.equal(managedOf('2026-12', 1, null), null);
  assert.equal(designatedOf(perf), 2); assert.equal(designatedOf([{ id: 1, name: 'a', total_designated: null }]), null); // 미입력은 0명 아님
  assert.equal(hoursOf(perf), 27); assert.equal(perDay(13, 2), 6.5); assert.equal(perDay(13, 0), null); assert.equal(perDay(null, 2), null);
});

test('user 12-31: 11월부터 관리 인원·기록일수 = 성과표 + 팀장이 근무하지 않은 날의 재고체크 인원·날, 10월까지는 그대로', () => {
  const perf = [{ id: 1, name: '가', mg_dates: ['2026-11-03', '2026-11-04'], total_managed: 9 }, { id: 2, name: '나', mg_dates: ['2026-11-03'], total_managed: 4 }];
  assert.equal(managedOf('2026-11', 999, perf, 26), 39);
  assert.equal(recordDays('2026-11', 20, perf, 5), 7);
  assert.equal(managedOf('2026-11', 999, perf, 0), 13);
  assert.equal(managedOf('2026-11', 999, perf, null), null);   // 재고체크를 못 받으면 확인 불가
  assert.equal(recordDays('2026-11', 20, perf, null), null);
  assert.equal(managedOf('2026-10', 250, perf, 26), 250);       // 10월까지 일일재고 기준 그대로
  assert.equal(recordDays('2026-10', 21, perf, 5), 21);
});

test('user 12-12: 중간 집계는 전월 같은 날짜까지 비교(전월에 없는 날은 마지막 날)', () => {
  assert.deepEqual(comparePeriod('2026-12', '2026-11', '2026-12-12'), { mid: true, to: '2026-12-12', cmpTo: '2026-11-12' });
  assert.deepEqual(comparePeriod('2026-03', '2026-02', '2026-03-31'), { mid: true, to: '2026-03-31', cmpTo: '2026-02-28' });
  assert.deepEqual(comparePeriod('2026-11', '2026-10', '2026-12-12'), { mid: false, to: null, cmpTo: null });
});

test('user 12-12: 마감 상태 — 달이 끝났다고 자동 마감 안 됨, 마감 뒤 숫자가 바뀌면 재확인 필요', () => {
  const f = { total_buy: 100, done: 60, due: 40 };
  assert.equal(reportState(false, null, f).state, '중간 집계');
  assert.equal(reportState(true, [], f).state, '마감 확인 필요');
  assert.equal(reportState(true, [{ at: 1, figures: f }], f).state, '마감 완료');
  const r = reportState(true, [{ at: 1, figures: f }], { ...f, done: 100, due: 0 });
  assert.equal(r.state, '재확인 필요'); assert.deepEqual(r.diffs.map(d => d.key), ['done', 'due']);
  assert.equal(reportState(true, [{ at: 1, figures: { total_buy: 1 } }, { at: 2, figures: f }], f).state, '마감 완료'); // 마지막 마감 기준
});

test('user 12-12: 마감 확인사항 — 결제 예정은 처리 예정, 실제 미기록·불일치만 확인 필요·오류, 지정 환자 수 미입력은 안 셈', () => {
  const pays = [{ name: '가', amount: 100, status: '결제 예정', lines: [{ date: '2026-12-09', item: '거즈', invoice: 'missing' }] }, { name: '나', amount: 50, status: '—', lines: [] }, { name: '다', amount: 30, status: '결제 완료', lines: [{ date: '2026-12-03', item: '팩', invoice: 'done' }] }];
  const perf = [{ id: 1, name: '나', total_designated: null, exclusions: [{ date: '2026-12-10', reason: '미기록 확인 필요' }, { date: '2026-12-05', reason: '성과 미작성일' }] }, { id: 2, name: '다', exclusions: [{ date: '2026-12-05', reason: '성과 미작성일' }] }];
  const c = monthChecks({ payments: pays, totalBuy: 180, payTableTotal: 180, perf, fails: [] });
  assert.deepEqual(c.map(x => [x.cat, x.kind]), [['결제', 'plan'], ['거래명세서', 'check'], ['결제', 'check'], ['근태', 'check'], ['성과표', 'check']]);
  assert.equal(c.filter(x => x.cat === '성과표').length, 1); // 같은 날은 한 번
  assert.ok(!c.some(x => /지정/.test(x.text)));
  const bad = monthChecks({ payments: [], totalBuy: 100, payTableTotal: 90, perf: [], fails: ['성과표'] });
  assert.deepEqual(bad.map(x => x.kind), ['fail', 'error']);
  assert.equal(monthChecks({ payments: [], totalBuy: 0, payTableTotal: 0, perf: [], fails: [] }).length, 0);
});

test('user 12-12: 직접 등록 업무 — 안 끝나면 다음 달 이월, 연말엔 한 번씩만', () => {
  const t = [{ id: 'a', cat: '재고', text: '반품', status: '진행 중', month: '2026-11' }, { id: 'b', cat: '결제', text: '확인', status: '완료', month: '2026-11', done_month: '2026-11' }, { id: 'c', cat: '근태', text: '새로', status: '확인 필요', month: '2027-01' }];
  const dec = tasksFor(t, '2026-12');
  assert.deepEqual(dec.open.map(x => [x.id, x.carried]), [['a', true]]); assert.equal(dec.done.length, 0);
  assert.deepEqual(tasksFor(t, '2026-11').done.map(x => x.id), ['b']);
  const y = tasksForYear(t, '2026'); assert.deepEqual(y.open.map(x => x.id), ['a']); assert.deepEqual(y.done.map(x => x.id), ['b']);
});

import { buyRange, buyCompare, buyPeriodLabel } from '../src/app/reportCheck.ts';
const yr = (y, vals) => vals.map((v, i) => (v == null ? null : { month: `${y}-${String(i + 1).padStart(2, '0')}`, general: v[0], prepaid: v[1], total: v[0] + v[1] }));
const full = (y, g, p) => yr(y, Array.from({ length: 12 }, () => [g, p]));

test('user 12-12 전년도 비교: 두 해 모두 1~12월 기록 → 연간 전체, 증감액·증감률(소수 첫째 자리)', () => {
  const prev = full(2025, 100000, 50000), cur = full(2026, 120000, 30000);
  const r = buyRange(prev, cur, null); assert.deepEqual(r, { start: 0, end: 11, endDay: null });
  const [t, g, p] = buyCompare(prev, cur, r, null);
  assert.deepEqual([t.prev, t.cur, t.diff, t.rate], [1800000, 1800000, 0, 0]);
  assert.deepEqual([g.diff, g.rate], [240000, 20]); assert.deepEqual([p.diff, p.rate], [-240000, -40]);
  assert.deepEqual(buyPeriodLabel(2026, r), ['2025년 1~12월', '2026년 1~12월']);
});

test('user 12-12 전년도 비교: 전년도 기록이 5월부터 → 5~12월만, 과거 1~4월을 더하면 다시 계산할 때 1월부터 · 중간에 기록 없는 달은 0원으로', () => {
  const cur = full(2026, 100, 0);
  const may = yr(2025, [null, null, null, null, [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]].map((v, i) => (i < 4 ? [0, 0] : i === 4 ? [50, 0] : i === 7 ? [0, 0] : [60, 0])));
  const r = buyRange(may, cur, null); assert.deepEqual([r.start, r.end], [4, 11]);
  assert.deepEqual(buyPeriodLabel(2026, r), ['2025년 5~12월', '2026년 5~12월']);
  assert.equal(buyCompare(may, cur, r, null)[0].prev, 50 + 60 * 6); // 8월 0원도 기간 안
  const added = may.map((m, i) => (i === 2 ? { ...m, general: 30, total: 30 } : m)); // 3월 기록 추가
  assert.equal(buyRange(added, cur, null).start, 2);
  const removed = may.map((m, i) => (i === 4 ? { ...m, general: 0, total: 0 } : m)); // 5월 기록 삭제 → 6월부터
  assert.equal(buyRange(removed, cur, null).start, 5);
});

test('user 12-12 전년도 비교: 연말 전 중간 집계는 같은 날짜까지(전년도 끝 달은 잘라서 받은 값) · 0원·자료 없음·조회 실패', () => {
  const prev = full(2025, 100, 10), cur = full(2026, 100, 10).map((m, i) => (i > 11 ? null : m));
  const r = buyRange(prev, cur, '2026-12-12'); assert.deepEqual(r, { start: 0, end: 11, endDay: 12 });
  assert.deepEqual(buyPeriodLabel(2026, r), ['2025.01.01~2025.12.12', '2026.01.01~2026.12.12']);
  const cut = { month: '2025-12', general: 40, prepaid: 0, total: 40 };
  assert.equal(buyCompare(prev, cur, r, cut)[0].prev, 110 * 11 + 40);
  const zeroP = full(2025, 100, 0); const rz = buyRange(zeroP, cur, null);
  const pz = buyCompare(zeroP, cur, rz, null)[2]; assert.deepEqual([pz.prev, pz.diff, pz.rate], [0, 120, null]); // 전년도 선결제 0원 → 증감률 '—'
  assert.equal(buyRange(full(2025, 0, 0), cur, null), null); // 비교 자료 없음
  assert.equal(buyRange(null, cur, null), null);
  assert.deepEqual(buyPeriodLabel(2027, { start: 1, end: 1, endDay: 29 }), ['2026.02.01~2026.02.28', '2027.02.01~2027.02.28']); // 해가 바뀌면 직전 연도 자동 · 없는 날은 그 달 끝
});

test('user 12-12 전년도 비교: 마감 뒤 과거 기록이 바뀌면 재확인 필요 · 예전 마감에 없는 칸은 비교 안 함', () => {
  const closes = [{ at: 1, figures: { total_buy: 1000, prev_total: 500 } }];
  const s = reportState(true, closes, { total_buy: 1000, prev_total: 600, cmp_total: 900 });
  assert.equal(s.state, '재확인 필요'); assert.deepEqual(s.diffs.map(d => d.key), ['prev_total']);
  assert.equal(reportState(true, [{ at: 1, figures: { total_buy: 1000 } }], { total_buy: 1000, prev_total: 600 }).state, '마감 완료');
});

import { summaryOf, yoyPlan, yoyTotal, yoyLabel } from '../src/app/reportCheck.ts';
test('user 12-12 밤 전년도 비교 v2: 등록된 합계 기간 + 그 밖 상세만 더함 · 합계가 없으면 상세 같은 기간(같은 날까지)', () => {
  assert.deepEqual(summaryOf({ amount: 6873694, range: '5~12월' }), { amount: 6873694, from: 4, to: 11 });
  assert.deepEqual(summaryOf({ amount: 100, range: null }), { amount: 100, from: 0, to: 11 });
  assert.equal(summaryOf({ amount: null }), null);
  const cur = full(2026, 100, 0), emptyP = full(2025, 0, 0), sum = summaryOf({ amount: 1000, range: '5~12월' });
  const p = yoyPlan(emptyP, sum, cur, null); assert.deepEqual([p.start, p.end, p.differ], [4, 11, false]);
  assert.deepEqual(yoyTotal(p, emptyP, cur, null), { prev: 1000, cur: 800, diff: -200, rate: -20 });
  const withJan = emptyP.map((m, i) => (i === 0 ? { ...m, general: 50, total: 50 } : i === 5 ? { ...m, general: 7, total: 7 } : m)); // 1월 상세 추가 · 6월 상세는 합계 기간 안이라 안 더함
  const p2 = yoyPlan(withJan, sum, cur, null); assert.deepEqual([p2.start, p2.prevStart], [0, 0]);
  assert.deepEqual(yoyTotal(p2, withJan, cur, null), { prev: 1050, cur: 1200, diff: 150, rate: 14.3 });
  const mid = yoyPlan(emptyP, sum, cur, '2026-12-12'); assert.equal(mid.differ, true);
  assert.deepEqual(yoyLabel(2026, mid), ['2025년 5~12월', '2026.05.01~2026.12.12']);
  assert.equal(yoyPlan(emptyP, sum, full(2026, 0, 0), null), null); // 당해 연도 기록 없음
  const noSum = yoyPlan(full(2025, 10, 0), null, cur, '2026-12-12'); assert.deepEqual([noSum.endDay, noSum.differ], [12, false]);
  assert.equal(yoyTotal(noSum, full(2025, 10, 0), cur, { month: '2025-12', general: 4, prepaid: 0, total: 4 }).prev, 10 * 11 + 4);
  assert.equal(yoyTotal(yoyPlan(full(2025, 0, 0).map((m, i) => (i === 3 ? { ...m, prepaid: 5, total: 0 } : m)), null, cur, null), full(2025, 0, 0), cur, null).rate, null); // 전년도 0원 → 증감률 —
});

test('user 12-24: 1월은 안 산 것 — full이면 전년도 비교는 늘 1~12월, 2~4월 지난 기록은 더하고 5월 이후는 합계만', () => {
  const sum = summaryOf({ amount: 1000, range: '5~12월', full: true });
  assert.deepEqual(sum, { amount: 1000, from: 4, to: 11, full: true });
  const cur = full(2026, 100, 0);
  const prev = full(2025, 0, 0).map((m, i) => (i >= 1 && i <= 4 ? { ...m, general: 10, total: 10 } : m)); // 2~5월 지난 기록 · 1월 없음
  const p = yoyPlan(prev, sum, cur, null);
  assert.deepEqual([p.start, p.end, p.prevStart, p.prevEnd], [0, 11, 0, 11]);
  assert.deepEqual(yoyTotal(p, prev, cur, null), { prev: 1030, cur: 1200, diff: 170, rate: 16.5 });
  assert.deepEqual(yoyLabel(2026, p), ['2025년 1~12월', '2026년 1~12월']);
  const mid = yoyPlan(prev, sum, cur, '2026-12-24');
  assert.deepEqual(yoyLabel(2026, mid), ['2025년 1~12월', '2026.01.01~2026.12.24']);
});

test('user 12-23: 재고 숫자 표시 — 장·개·박스 정수, 하루 1개 미만은 사용 주기, kg·ml 소수 유지, 하루 평균 분모는 진료일', async () => {
  const { qtyText, perDayText, yearItemUse } = await import('../src/app/reportCheck.ts');
  assert.equal(qtyText(9.98, 'ea'), '10'); assert.equal(qtyText(446, 'sheet'), '446'); assert.equal(qtyText(1.25, 'kg'), '1.25');
  assert.equal(perDayText(446 / 140, 'sheet'), '3');          // 3.19장 → 3
  assert.equal(perDayText(33 / 140, 'sheet'), '4일에 1장');   // 0.24장 → 4.2일에 1장
  assert.equal(perDayText(69 / 140, 'sheet'), '2일에 1장');
  assert.equal(perDayText(9.98 / 140, 'ea'), '14일에 1개');
  assert.equal(perDayText(142 / 140, 'kg'), '1.0'); assert.equal(perDayText(0.35, 'kg'), '0.4');
  assert.equal(perDayText(0, 'sheet'), '0'); assert.equal(perDayText(null, 'sheet'), '—');
  const y = yearItemUse([null, null, null, null, null, 100, 100, 100, 46, 50, 25, 25], [null, null, null, null, null, 10, 10, 10, 10, 10, 10, 10], { used: 446, clinic_days: 140 });
  assert.equal(y.days, 140); assert.equal(y.raw, 446 / 140);     // 반올림 전 값 그대로
  const old = yearItemUse([null, null, null, null, null, 100, 100, 100, 46, 50, 25, 25], [null, null, null, null, null, 10, 10, 10, 10, 10, 10, 10], { used: 446 });
  assert.equal(old.days, 70);                                       // 서버가 진료일을 안 주면 예전 방식
});
