// 월말·연말 보고 집계 상태·마감 확인사항(2026-12-12 사용자 '피부팀 월말·연말 보고서 개선 및 집계 검증' + 시안 승인)
// 화면 없이 계산만: 기록일수 · 같은 기간 비교 · 마감 상태(중간 집계 / 마감 확인 필요 / 마감 완료 / 재확인 필요) · 자동 확인 · 직접 등록 업무 이월

export const MG_FROM = '2026-11'; // 성과표 기준 시작 달(2026-11-30 사용자) — 그 전 달은 예전 기준 그대로

type Perf = { id: number; name: string; status?: string; mg_dates?: string[]; total_managed?: number | null; total_designated?: number | null; total_hours?: number | null; exclusions?: { date: string; reason: string }[] } ;

// 기록일수: 11월부터 = 관리 수가 집계에 들어간 날(직원 모두의 날짜를 겹치지 않게, 같은 날 여러 명은 1일)
// + 팀장이 근무하지 않은 날 중 재고체크 총 피부관리 인원이 있는 날(offDays, 2026-12-31 사용자 — 성과표 날짜와 겹치지 않음).
// 10월까지 = 예전 기준(일일재고 피부관리 인원이 있는 날, 서버 open_days). 성과·재고체크를 못 받았으면 null(0으로 보이지 않게).
export function recordDays(month: string, openDays: number, perf: Perf[] | null, offDays?: number | null): number | null {
  if (month < MG_FROM) return openDays || 0;
  if (!perf || offDays === null) return null;
  return new Set(perf.flatMap(r => r.mg_dates || [])).size + (offDays || 0);
}
// 관리 인원: 11월부터 = 성과표(예약표 포함) 관리 수 합 + 팀장이 근무하지 않은 날(상담·휴무·연차 등)의 재고체크 총 피부관리 인원
// (2026-12-31 사용자 '근무 안 한 날은 재고체크의 총 관리 인원으로' — 그런 날은 성과표가 직원 관리 수를 빼므로 겹치지 않음),
// 10월까지는 일일재고 합. 성과나 재고체크를 못 받으면 null.
export function managedOf(month: string, invPatients: number, perf: Perf[] | null, offPatients?: number | null): number | null {
  if (month < MG_FROM) return invPatients || 0;
  if (!perf || offPatients === null) return null;
  return perf.reduce((s, r) => s + (Number(r.total_managed) || 0), 0) + (offPatients || 0);
}
// 지정 환자 수 합: 적힌 값만 더함 — 모두 미입력이면 null(0명으로 바꾸지 않음)
export function designatedOf(perf: Perf[] | null): number | null {
  if (!perf) return null;
  const known = perf.filter(r => r.total_designated != null);
  return known.length ? known.reduce((s, r) => s + Number(r.total_designated), 0) : null;
}
export function hoursOf(perf: Perf[] | null): number | null {
  if (!perf) return null;
  const known = perf.filter(r => r.total_hours != null);
  return known.length ? Math.round(known.reduce((s, r) => s + Number(r.total_hours), 0) * 10) / 10 : null;
}
export const perDay = (n: number | null, d: number | null) => (n != null && d ? Math.round((n / d) * 10) / 10 : null);

const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
// 중간 집계 비교 기간: 보고 월이 오늘이 든 달이면 비교 월도 같은 날짜까지(전월에 그 날이 없으면 마지막 날까지)
export function comparePeriod(month: string, cmp: string, today: string): { mid: boolean; to: string | null; cmpTo: string | null } {
  const mid = today.slice(0, 7) === month;
  if (!mid) return { mid, to: null, cmpTo: null };
  const day = Math.min(Number(today.slice(8, 10)), lastDay(cmp));
  return { mid, to: today, cmpTo: `${cmp}-${String(day).padStart(2, '0')}` };
}
export const periodLabel = (month: string, to: string | null) => `${Number(month.slice(5))}/1 ~ ${Number(month.slice(5))}/${to ? Number(to.slice(8, 10)) : lastDay(month)}`;

// 마감 기록 = inv_meta 'rep:close:…' 목록(덧붙이기만), 마지막 것이 지금 마감. 마감 때 숫자와 지금 숫자가 다르면 '재확인 필요'.
export type Figures = Record<string, number | null>;
export type Close = { at: number; by?: string | null; figures: Figures; staff?: { id: number; name: string; remain_leave: number | null }[]; basis?: string };
export const FIG_LABEL: Record<string, string> = { prev_total: '전년도 비교 · 전년도 총 구매금액', prev_general: '전년도 비교 · 전년도 일반 구매', prev_prepaid: '전년도 비교 · 전년도 선결제 신규 구매', cmp_total: '전년도 비교 · 당해 연도 총 구매금액', total_buy: '총 구매금액', done: '결제 완료', due: '결제 예정', general: '일반 구매', prepaid: '선결제 신규 구매', refund: '환급 입금', record_days: '기록일수', patients: '관리 인원', designated: '지정 환자 수', in_count: '입고 건수', no_invoice: '거래명세서 미등록' };
const UNIT: Record<string, string> = { record_days: '일', patients: '명', designated: '명', in_count: '건', no_invoice: '건' };
export const figText = (k: string, v: number | null) => (v == null ? '—' : UNIT[k] ? `${v}${UNIT[k]}` : `${Math.round(v).toLocaleString('ko-KR')}원`);
export type State = '중간 집계' | '마감 확인 필요' | '마감 완료' | '재확인 필요';
export function reportState(ended: boolean, closes: Close[] | null | undefined, now: Figures): { state: State; last: Close | null; diffs: { key: string; before: number | null; after: number | null }[] } {
  const last = closes?.length ? closes[closes.length - 1] : null;
  if (!last) return { state: ended ? '마감 확인 필요' : '중간 집계', last: null, diffs: [] };
  const diffs = Object.keys(last.figures || {}).filter(k => k in now && (last.figures[k] ?? null) !== (now[k] ?? null)).map(k => ({ key: k, before: last.figures[k] ?? null, after: now[k] ?? null }));
  return { state: diffs.length ? '재확인 필요' : '마감 완료', last, diffs };
}

// 마감 확인사항: plan = 정상적인 처리 예정 · check = 실제 미기록·확인 필요 · fail = 조회 실패로 확인 불가 · error = 집계 불일치
export type Check = { cat: string; text: string; kind: 'plan' | 'check' | 'fail' | 'error' };
export const KIND_LABEL: Record<Check['kind'], string> = { plan: '처리 예정', check: '확인 필요', fail: '확인 불가', error: '집계 오류' };
type PayLite = { name: string; amount: number; status?: string; lines?: { date: string; item: string; invoice?: string }[] };
const mdd = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const won = (v: number) => `${Math.round(v).toLocaleString('ko-KR')}원`;
export function monthChecks(o: { payments: PayLite[] | null; totalBuy: number | null; payTableTotal: number | null; noAmount?: number; perf: Perf[] | null; fails: string[]; diffs?: { key: string; before: number | null; after: number | null }[] }): Check[] {
  const out: Check[] = [];
  for (const f of o.fails) out.push({ cat: '조회', text: `${f} 자료를 불러오지 못했어요`, kind: 'fail' });
  for (const p of o.payments || []) {
    if (p.status === '결제 예정' && p.amount > 0) out.push({ cat: '결제', text: `${p.name} 월말 결제 ${won(p.amount)}`, kind: 'plan' });
    if (p.status === '—' && p.amount > 0) out.push({ cat: '결제', text: `${p.name} 결제 시점 미정 ${won(p.amount)} — 결제 완료·예정에 안 들어감`, kind: 'check' });
    for (const l of p.lines || []) if (l.invoice === 'missing') out.push({ cat: '거래명세서', text: `${mdd(l.date)} ${p.name} · ${l.item} 미등록`, kind: 'check' });
  }
  if (o.noAmount) out.push({ cat: '입고', text: `금액 미입력 입고 ${o.noAmount}건`, kind: 'check' });
  const unwritten = new Set<string>();
  for (const r of o.perf || []) for (const x of r.exclusions || []) {
    if (x.reason.startsWith('미기록')) out.push({ cat: '근태', text: `${mdd(x.date)} ${r.name} · 근태 미기록`, kind: 'check' });
    if (x.reason === '성과 미작성일') unwritten.add(x.date);
  }
  for (const d of [...unwritten].sort()) out.push({ cat: '성과표', text: `${mdd(d)} 성과 미작성(모두 빈칸·0명) — 집계에서 빠짐`, kind: 'check' });
  // 요약과 상세 표가 같은 자료인데 합계가 다르면 집계 오류(단위·대상이 다른 지표끼리는 견주지 않음)
  if (o.totalBuy != null && o.payTableTotal != null && Math.round(o.totalBuy) !== Math.round(o.payTableTotal)) out.push({ cat: '집계', text: `총 구매금액 ${won(o.totalBuy)} ≠ 입고·결제 내역 합계 ${won(o.payTableTotal)}`, kind: 'error' });
  for (const d of o.diffs || []) out.push({ cat: '마감 후 변경', text: `${FIG_LABEL[d.key] || d.key} ${figText(d.key, d.before)} → ${figText(d.key, d.after)}`, kind: 'error' });
  return out;
}

// 직접 등록 업무(inv_meta 'rep:tasks'): 상태 확인 필요 · 처리 예정 · 진행 중 · 완료. 완료 안 된 업무는 다음 달에도 보이고 '이월'.
export type Task = { id: string; cat: string; text: string; owner?: string; due?: string; status: '확인 필요' | '처리 예정' | '진행 중' | '완료'; month: string; done_month?: string };
export const TASK_STATES: Task['status'][] = ['확인 필요', '처리 예정', '진행 중', '완료'];
export function tasksFor(tasks: Task[] | null | undefined, month: string) {
  const list = (tasks || []).filter(t => t.month <= month && (t.status !== '완료' || t.done_month === month));
  return { open: list.filter(t => t.status !== '완료').map(t => ({ ...t, carried: t.month < month })), done: list.filter(t => t.status === '완료') };
}
// 연말: 그 해까지 만든 업무 중 안 끝난 것(한 번씩만) = 다음 해 이월
export function tasksForYear(tasks: Task[] | null | undefined, year: string) {
  const list = (tasks || []).filter(t => t.month.slice(0, 4) <= year);
  return { open: list.filter(t => t.status !== '완료'), done: list.filter(t => t.status === '완료' && (t.done_month || '').startsWith(year)) };
}

// 전년도 대비 구매 현황(2026-12-12 사용자): 등록된 구매 기록만 기준 — 마감·완전성 확인 조건 없음(사용자 '확인 절차 추가하지 마').
// 비교 기간 = 두 해 모두 구매 기록이 있는 달부터(늦게 시작한 쪽의 첫 기록 달 1일) ~ 전년도 마지막 기록 달 끝 · 당해 연도 집계 기준일 중 이른 날(같은 월·일).
// 과거 기록을 더하거나 고치면 다시 조회할 때 그대로 다시 계산된다(저장하지 않음).
export type BuyMonth = { month: string; general: number; prepaid: number; total: number } | null;
export type BuyRange = { start: number; end: number; endDay: number | null }; // 달 번호 0~11, endDay = 끝 달의 마지막 날(그 달 전체면 null)
const hasBuy = (m: BuyMonth) => !!m && (m.total !== 0 || m.general !== 0 || m.prepaid !== 0);
export function buyRange(prev: BuyMonth[] | null, cur: BuyMonth[], asOf: string | null): BuyRange | null {
  if (!prev) return null;
  const pf = prev.findIndex(hasBuy), cf = cur.findIndex(hasBuy);
  if (pf < 0 || cf < 0) return null;
  let pl = -1; prev.forEach((m, i) => { if (hasBuy(m)) pl = i; });
  const curEnd = asOf ? Number(asOf.slice(5, 7)) - 1 : 11;
  const start = Math.max(pf, cf), end = Math.min(pl, curEnd);
  if (end < start) return null;
  const endDay = asOf && end === curEnd ? Number(asOf.slice(8, 10)) : null;
  return { start, end, endDay };
}
export type BuyRow = { key: 'total' | 'general' | 'prepaid'; label: string; prev: number; cur: number; diff: number; rate: number | null };
// prevCut = 끝 달을 endDay까지만 센 전년도 값(endDay가 있을 때) · 당해 연도 끝 달은 이미 집계 기준일까지라 그대로
export function buyCompare(prev: BuyMonth[], cur: BuyMonth[], r: BuyRange, prevCut: BuyMonth): BuyRow[] {
  const sum = (arr: BuyMonth[], k: 'total' | 'general' | 'prepaid', cutLast: BuyMonth | undefined) => {
    let t = 0;
    for (let i = r.start; i <= r.end; i++) t += ((i === r.end && cutLast !== undefined ? cutLast : arr[i])?.[k]) || 0;
    return Math.round(t);
  };
  const rows: [BuyRow['key'], string][] = [['total', '총 구매금액'], ['general', '일반 구매'], ['prepaid', '선결제 신규 구매']];
  return rows.map(([key, label]) => {
    const p = sum(prev, key, r.endDay != null ? prevCut : undefined), c = sum(cur, key, undefined);
    return { key, label, prev: p, cur: c, diff: c - p, rate: p !== 0 ? Math.round(((c - p) / p) * 1000) / 10 : null };
  });
}
const lastDayOf = (y: number, mi: number) => new Date(Date.UTC(y, mi + 1, 0)).getUTCDate();
export function buyPeriodLabel(year: number, r: BuyRange): [string, string] {
  const one = (y: number) => {
    const day = r.endDay != null ? Math.min(r.endDay, lastDayOf(y, r.end)) : null;
    if (day == null) return `${y}년 ${r.start + 1}~${r.end + 1}월`;
    const p = (n: number) => String(n).padStart(2, '0');
    return `${y}.${p(r.start + 1)}.01~${y}.${p(r.end + 1)}.${p(day)}`;
  };
  return [one(year - 1), one(year)];
}

// 연간 결산 요약 안 전년도 비교 v2(2026-12-12 밤 사용자): 총 구매금액만 · 전년도에 등록된 합계(inv_meta year_total — 'M~N월' 기간 한 줄)도 쓴다.
// 합계 기간 안의 달은 합계만 쓰고(그 달의 상세 기록은 더하지 않음 — 중복 방지, 합계를 상세로 바꾸지도 않음), 합계 기간 밖 달의 상세 기록만 더해 기간을 넓힌다.
// full(2026-12-24 사용자 '1월은 내가 안 산 거니까 그냥 1년'): 합계 기간 밖 달은 기록이 없으면 구매 0원 — 비교 기간은 늘 1~12월.
export type YearSummary = { amount: number; from: number; to: number; full?: boolean } | null; // 달 번호 0~11
export function summaryOf(t: { amount: number | null; range?: string | null; full?: boolean } | null | undefined): YearSummary {
  if (!t || t.amount == null || !Number.isFinite(Number(t.amount))) return null;
  const m = /(\d{1,2})\s*~\s*(\d{1,2})\s*월/.exec(t.range || '');
  const from = m ? Number(m[1]) - 1 : 0, to = m ? Number(m[2]) - 1 : 11;
  return from >= 0 && to <= 11 && from <= to ? { amount: Math.round(Number(t.amount)), from, to, ...(t.full ? { full: true } : {}) } : null;
}
export type YoyPlan = { start: number; end: number; endDay: number | null; prevStart: number; prevEnd: number; summary: YearSummary; differ: boolean };
export function yoyPlan(prev: BuyMonth[] | null, sum: YearSummary, cur: BuyMonth[], asOf: string | null): YoyPlan | null {
  if (!cur.some(hasBuy)) return null;
  if (!sum) {
    const r = buyRange(prev, cur, asOf);
    return r ? { ...r, prevStart: r.start, prevEnd: r.end, summary: null, differ: false } : null;
  }
  const extra = (prev || []).map((m, i) => (i < sum.from || i > sum.to) && hasBuy(m) ? i : -1).filter(i => i >= 0);
  const prevStart = sum.full ? 0 : Math.min(sum.from, ...extra), prevEnd = sum.full ? 11 : Math.max(sum.to, ...extra);
  const curEnd = asOf ? Number(asOf.slice(5, 7)) - 1 : 11, end = Math.min(prevEnd, curEnd);
  if (end < prevStart) return null;
  const endDay = asOf && end === curEnd ? Number(asOf.slice(8, 10)) : null;
  return { start: prevStart, end, endDay, prevStart, prevEnd, summary: sum, differ: endDay != null || end < prevEnd };
}
export type YoyTotal = { prev: number; cur: number; diff: number; rate: number | null };
export function yoyTotal(p: YoyPlan, prev: BuyMonth[] | null, cur: BuyMonth[], prevCut: BuyMonth): YoyTotal {
  let pv = 0, cv = 0;
  if (p.summary) {
    pv = p.summary.amount;
    for (let i = p.prevStart; i <= p.prevEnd; i++) if (i < p.summary.from || i > p.summary.to) pv += prev?.[i]?.total || 0;
    for (let i = p.start; i <= p.end; i++) cv += cur[i]?.total || 0;
  } else {
    const t = buyCompare(prev || [], cur, p, prevCut)[0]; pv = t.prev; cv = t.cur;
  }
  pv = Math.round(pv); cv = Math.round(cv);
  return { prev: pv, cur: cv, diff: cv - pv, rate: pv !== 0 ? Math.round(((cv - pv) / pv) * 1000) / 10 : null };
}
export function yoyLabel(year: number, p: YoyPlan): [string, string] {
  const pad = (n: number) => String(n).padStart(2, '0');
  const months = (y: number, a: number, b: number) => (a === b ? `${y}년 ${a + 1}월` : `${y}년 ${a + 1}~${b + 1}월`);
  const cutCur = (y: number) => `${y}.${pad(p.start + 1)}.01~${y}.${pad(p.end + 1)}.${pad(Math.min(p.endDay!, lastDayOf(y, p.end)))}`;
  if (!p.summary) return buyPeriodLabel(year, p);
  return [months(year - 1, p.prevStart, p.prevEnd), p.endDay != null ? cutCur(year) : months(year, p.start, p.end)];
}


// 연말 ⑤ 연간 사용량·하루 평균(2026-12-13 사용자 '월간 사용량과 연간 합산을 비교해 검증한 뒤 하루 평균 다시 계산'):
// rep[i] = 그 달 월말 보고의 사용량(그 달을 못 받았으면 null, 아직 안 온 달도 null) · days[i] = 그 달 영업일(못 받았거나 안 온 달 null)
// rec = 사용 기록에서 바로 센 값(/year-use — 연간 합과 달별 합). 연간 사용량은 rec가 있으면 rec(한 곳에서 센 값), 월별 합계와 다르면 mismatch.
// 하루 평균 분모 = 처음 쓴 달부터 마지막 집계 달까지의 영업일 합 — 그 사이 안 쓴 달도 넣음(예전엔 쓴 달만 넣어 크게 나왔음).
// 2026-12-23 사용자 '실제 재고 기록 기간과 진료일 수 기준': 서버가 준 진료일(clinic_days = 품목 기록 시작일 ~ 마지막 재고조사일, 빨간 날·병원휴무 뺌)이
// 있으면 그것이 분모 — 영업일(피부관리 인원을 적은 날)은 예전 앱 자료가 사진으로 받은 날뿐이라 분모가 작아져 평균이 크게 나왔음. raw = 반올림 전 평균.
export type ItemYearUse = { used: number | null; repSum: number; mismatch: boolean; badMonths: number[]; days: number | null; perDay: number | null; raw: number | null };
// 2026-12-25 사용자 문서: rec.est(첫 해 — 지난 기록·첫 재고조사로 보완)면 연간 합이 월별 합계와 다른 게 정상이라 합계 차이로 안 셈, rec.used = null(계산 불가)이면 '—'
export function yearItemUse(rep: (number | null)[], days: (number | null)[], rec: { used: number | null; months?: number[]; clinic_days?: number | null; est?: boolean; partial?: string | null } | null): ItemYearUse {
  const r1 = (v: number) => Math.round(v * 1000) / 1000;
  const repSum = r1(rep.reduce<number>((a, v) => a + (v || 0), 0));
  const badMonths: number[] = [];
  if (rec?.months) rec.months.forEach((v, i) => { if (days[i] != null && Math.abs((rep[i] || 0) - v) > 0.001) badMonths.push(i); });
  const mismatch = !!rec && (badMonths.length > 0 || (!rec.est && !rec.partial && rec.used != null && Math.abs(repSum - rec.used) > 0.001));
  const used = rec ? (rec.used == null ? null : r1(rec.used)) : repSum;
  const per = (i: number) => (rec?.months ? rec.months[i] : rep[i]) || 0;
  let first = -1, last = -1;
  for (let i = 0; i < 12; i++) { if (first < 0 && per(i) > 0) first = i; if (days[i] != null) last = i; }
  let d: number | null = null;
  if (first >= 0 && last >= first) for (let i = first; i <= last; i++) if (days[i] != null) d = (d || 0) + (days[i] as number);
  if (rec?.clinic_days) d = rec.clinic_days;
  return { used, repSum, mismatch, badMonths, days: d, perDay: perDay(used, d), raw: d && used != null ? used / d : null };
}

// 재고 앱 숫자 표시 기준(2026-12-23 사용자): 장·개·박스처럼 세는 단위는 정수로 반올림, 하루 평균이 1개 미만이면 사용 주기('N일에 1장'),
// kg·g·ml·l는 소수점 유지(평균은 한 자리), 계산은 반올림 전 값 그대로 — 화면 글자만 바꿈
const COUNT_UNIT: Record<string, string> = { sheet: '장', 장: '장', ea: '개', 개: '개', pcs: '개', box: '박스', 박스: '박스', set: '세트', 세트: '세트', 봉: '봉', bottle: '병', 병: '병' };
export const isCountUnit = (unit: string | null | undefined) => !!unit && (unit.trim().toLowerCase() in COUNT_UNIT || unit.trim() in COUNT_UNIT);
const countWord = (unit: string) => COUNT_UNIT[unit.trim().toLowerCase()] || COUNT_UNIT[unit.trim()] || unit;
/** 수량 표시: 세는 단위는 정수, 그 밖은 소수 둘째 자리까지 */
export function qtyText(v: number | null | undefined, unit: string | null | undefined): string {
  if (v == null) return '—';
  if (isCountUnit(unit)) return Math.round(v).toLocaleString('ko-KR');
  return (Math.round(v * 100) / 100).toLocaleString('ko-KR');
}
/** 모델링팩 하루 평균 사용 인원(2026-12-25 사용자 '가'): 사용 인원 합 ÷ 같은 날 수, 소수 첫째 자리 + '명' */
export function peopleText(people: number | null | undefined, days: number | null | undefined): string {
  if (people == null || !days) return '—';
  return `${(Math.round((people / days) * 10) / 10).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}명`;
}
export const isModeling = (name: string | null | undefined) => !!name && name.includes('모델링');
/** 하루 평균 표시: raw = 반올림 전 평균(사용량 ÷ 날 수) */
export function perDayText(raw: number | null | undefined, unit: string | null | undefined): string {
  if (raw == null || !isFinite(raw)) return '—';
  if (raw === 0) return '0';
  if (isCountUnit(unit)) {
    if (raw < 1) return `${Math.max(1, Math.round(1 / raw))}일에 1${countWord(unit!)}`;
    return Math.round(raw).toLocaleString('ko-KR');
  }
  return (Math.round(raw * 10) / 10).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
