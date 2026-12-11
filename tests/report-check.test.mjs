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
