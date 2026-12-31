import { useEffect, useState } from 'react';
import { LoadingBox } from '../Feedback';
import { announceInventory, fmtQty, invGet, invSend, shiftMonth, subscribeInventory, todayLocal } from '../../inventoryApi';
import { askConfirm } from '../AlertDialog';
import { isHomeScreenApp, paperToPdf, sharePdf } from '../../reportPdf';
import { InvThumb, Seg, errText } from './shared';
import { invoiceSrc } from '../../inventoryApi';
import { staffGet } from '../../staffApi';
import { staleReload } from '../../staleReload';
import { BookSummary, bookHasAny, type BookSum } from '../StaffBook';
import { MG_FROM, comparePeriod, designatedOf, hoursOf, managedOf, monthChecks, perDay, periodLabel, recordDays, reportState, tasksFor, tasksForYear, KIND_LABEL, TASK_STATES, FIG_LABEL, figText, type Check, type Close, type Figures, type Task, summaryOf, yoyPlan, yoyTotal, type BuyMonth, type YearSummary, type YoyPlan, type YoyTotal, yearItemUse, type ItemYearUse, qtyText, perDayText, peopleText, isModeling } from '../../reportCheck';

// 직원 성과표 한 명(GET /api/staff/performance)
export type MonthStaff = { id: number; name: string; status?: string; work_days?: number | null; total_hours?: number | null; total_managed?: number | null; avg_managed?: number | null; total_designated?: number | null; leave_used?: number | null; remain_leave?: number | null; mg_dates?: string[]; mg_days?: number | null; sat_off_count?: number | null; rate_managed?: number | null; exclusions?: { date: string; reason: string }[] };
export type MonthRep = { month: string; spend_total: number; spend_general: number; spend_prepaid: number; in_count: number; no_invoice: number; no_amount: number; patients: number; open_days: number;
  off_patients?: number | null; off_days?: number | null; // 팀장이 근무하지 않은 날의 재고체크 총 피부관리 인원·그런 날 수(2026-12-31)
  usage: { id: number; name: string; stock_unit: string; used: number; per_day: number | null; people?: number | null }[];
  inbound?: { date: string; kind: string; qty: number; bonus_qty: number; amount: number | null; invoice: number; memo: string | null; item_name: string; stock_unit: string; vendor_name: string | null; payment_method: string | null; cancelled_at?: number | null; cancel_reason?: string | null }[];
  prepaid?: { id: number; name: string; stock_unit: string; vendor_stock: number; hospital_stock: number }[];
  stock?: { id: number; name: string; stock_unit: string; hospital_stock: number; min_stock: number }[]; as_of?: string | null;
  payments?: Pay[]; pay_done?: number; pay_due?: number; pay_leader?: number; count_date?: string | null; until?: string | null;
  spend_buy?: number; bal_used?: number; bal_refund?: number };
// 2026-11-29 사용자: 지출 합계 = 실제로 나간 돈 — 그 달 업체 잔액 환급 입금(환급일 달)을 뺀다
export type PrevYear = { year: string; amount: number; range: string | null };
export type YearBuy = { prev: BuyMonth[] | null; cut: BuyMonth; sum: YearSummary } | 'fail' | null;
export type UseFlag = { kind: 'dup' | 'unit' | 'odd' | 'period'; date: string; qty: number; n?: number; daily?: boolean; delta?: number; median?: number; daily_date?: string };
export type UseCheckKind = 'dup_past' | 'dup_unsure' | 'no_opening' | 'opening_neg' | 'no_count' | 'count_neg' | 'pre_neg' | 'used_neg' | 'burn_den' | 'burn_high' | 'days_zero';
export type YearUse = { id: number; people?: number | null; name?: string; stock_unit?: string; mode?: 'carry' | 'new' | 'first' | 'none'; merged?: { date: string; qty: number }[]; est?: boolean; real_in?: number; past_in?: number; closing?: number; count?: number | null; pre?: number | null; post?: number | null; burn?: number | null; first_date?: string | null; checks?: { kind: UseCheckKind; date?: string; qty?: number }[];
  opening: number; in_qty: number; used: number | null; has_before: boolean; since?: string | null; partial?: string | null; rec_used?: number; rec_from?: string | null; clinic_days?: number | null; months?: number[]; rows?: number; flags?: UseFlag[] };
export type UseExcluded = { nondaily: number; sample: number };
// 5번 결제 내역에서 업체 잔액으로 낸 금액만 표기(2026-11-19 사용자 '따로 블록 없이 결제됐다는 것만')
export type Pay = { bal_used?: number; bal_reason?: string | null; refunds?: { date: string; amount: number }[]; vendor_id: number; name: string; company: string | null; payment_method: string | null; timing?: 'order' | 'month' | 'leader' | null; when: string; can_mark?: boolean; paid_mark?: boolean; amount: number; pay_dates?: string[]; in_dates?: string[]; in_items?: number; status?: string; lines?: { date: string; item: string; qty: number; unit: string; note: string | null; invoice?: 'done' | 'missing' | 'none'; invoice_ids?: string | null }[]; holder?: string | null; bank?: string | null; account?: string | null };
const mdd = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
// 결제 내역(2026-11-12 사용자 시안 5, 원장님 보고용): 그 달에 거래한 업체만(결제했거나 병원으로 물건이 들어온 곳 — 0원·업체 보관에서 입고·선결제 포함),
// 칸 = 번호 · 업체 · 입고일 · 품목 · 수량 · 결제 방법·상태 · 결제금액. 칸 색칠 없이 금액(굵게)·상태(작은 태그)만 강조, 결제 예정은 연핑크.
// 계좌입금 = 그 달에 계좌로 보낼 업체 줄(연핑크), 결제 요약 = 결제 완료 · 결제 예정 · 합계.
const traded = (list: Pay[]) => list.filter(p => p.amount > 0 || (p.lines?.length ?? 0) > 0 || (p.refunds?.length ?? 0) > 0);
const refundSum = (p: Pay) => (p.refunds || []).reduce((t, r) => t + r.amount, 0);
// 팀장 결제(2026-11-20 사용자): 보고서 줄엔 보이되 합계·지출 계산에서 뺀다
const isLeader = (p: Pay) => p.status === '팀장 결제';
const hospitalSum = (list: Pay[]) => list.reduce((x, p) => x + (isLeader(p) ? 0 : p.amount), 0);
function PayStatus({ p, month }: { p: Pay; month?: string }) {
  // 2026-11-20 사용자: 계좌입금·방문결제는 '· 결제 시 배송/월말 결제'를 붙이고, 업체 잔액으로 낸 것도 결제는 끝났으니 '결제 완료'
  const st = p.status === '잔액 차감' ? '결제 완료' : p.status;
  const how = p.payment_method && !/카드|온라인|홈페이지/.test(p.payment_method) && (p.timing === 'order' || p.timing === 'month') ? ` · ${p.timing === 'order' ? '결제 시 배송' : '월말 결제'}` : '';
  // 월말 결제 입금 확인(2026-11-20 사용자 '버튼 따로 없이'): 상태 태그를 누르면 결제 예정 ↔ 결제 완료
  const toggle = async () => {
    const done = st === '결제 완료';
    if (!await askConfirm({ title: done ? '결제 예정으로 되돌릴까요?' : '결제 완료로 바꿀까요?', message: p.name, kind: 'ask' })) return;
    await invSend('POST', '/paid', { vendor_id: p.vendor_id, month, paid: !done }); announceInventory();
  };
  const cls = st === '결제 완료' ? 'is-done' : st === '결제 예정' ? 'is-due' : isLeader(p) ? 'is-leader' : '';
  return <>{p.payment_method ? `${p.payment_method}${how}` : '—'}<br />{p.can_mark && month ? <button type="button" className={`iv-pstate is-tap ${cls}`} onClick={toggle}>{st}</button>
    : cls ? <span className={`iv-pstate ${cls}`}>{st}</span> : <small className="iv-muted">{st || '—'}</small>}</>;
}
// 업체 잔액으로 낸 결제(2026-11-20 사용자 '결제했는데 이중결제해서 이만큼 빠졌다고 꼭 표시'): 구매 금액 → 중복 결제 잔액 차감 → 실제 결제금액
const balLabel = (p: Pay) => `${p.bal_reason ? `${p.bal_reason.split(',')[0]} ` : '업체 '}잔액 차감`;
function BalCalc({ p }: { p: Pay }) {
  return <span className="iv-balcalc"><small>구매 금액 {won(p.amount + (p.bal_used || 0))}</small><small>{balLabel(p)} −{won(p.bal_used || 0)}</small><b className="iv-pamt">{won(p.amount)}</b></span>;
}
function PayTable({ list, month }: { list: Pay[]; month?: string }) {
  const [big, setBig] = useState<string[] | null>(null);
  if (!list.length) return <p className="sf-hint">기록 없음</p>;
  const Inv = ({ l }: { l: NonNullable<Pay['lines']>[number] }) => l.invoice_ids ? <button type="button" className="iv-pinv is-done" onClick={() => setBig(String(l.invoice_ids).split(','))}>등록</button>
    : l.invoice === 'done' ? <span className="iv-pinv is-done">등록</span> : l.invoice === 'missing' ? <span className="iv-pinv is-missing">미등록</span> : <span className="iv-muted">—</span>;
  // 2026-11-30 사용자 '안 잘리게' — 아이패드(사파리) 인쇄가 업체 묶음(합친 칸) 가운데서 줄을 잘라서, 업체마다 표를 따로 두고(칸 폭은 같게) 묶음째 다음 장으로 넘김
  const cols = <colgroup><col className="w-no" style={{ width: '6%' }} /><col style={{ width: '12%' }} /><col style={{ width: '8%' }} /><col style={{ width: '21%' }} /><col style={{ width: '10%' }} /><col style={{ width: '9%' }} /><col style={{ width: '18%' }} /><col style={{ width: '16%' }} /></colgroup>;
  return <div className="iv-scroll iv-paygrp"><table className="iv-form-tbl">{cols}<thead><tr><th className="c w-no">번호</th><th>업체</th><th className="c">입고일</th><th>품목</th><th className="num">수량</th><th className="c">명세서</th><th className="c">결제 방법 · 상태</th><th className="num">결제금액</th></tr></thead></table>
    {list.map((p, i) => { const lines = p.lines?.length ? p.lines : (p.refunds?.length ? [] : [null]); const rf = p.refunds || []; const n = lines.length + rf.length;
      const head = (j: number) => j === 0 && <><td className="c" rowSpan={n}>{i + 1}</td><td rowSpan={n}>{p.name}</td></>;
      const tail = (j: number) => j === 0 && <><td className="c" rowSpan={n}><PayStatus p={p} month={month} /></td><td className={`num${isLeader(p) ? ' iv-leader-amt' : ''}`} rowSpan={n}>{p.bal_used ? <BalCalc p={p} /> : p.amount ? <b className="iv-pamt">{won(p.amount)}</b> : '0원'}{rf.length ? <small className="iv-pay-co">환급 입금 {won(refundSum(p))}</small> : null}</td></>;
      return <table key={p.vendor_id} className="iv-form-tbl">{cols}<tbody>{[...lines.map((l, j) => <tr key={`${p.vendor_id}-${j}`}>
        {head(j)}
        <td className="c">{l ? mdd(l.date) : '—'}</td>
        <td>{l ? <>{l.item}{l.note && <small className="iv-pay-co">{l.note}</small>}</> : '—'}</td>
        <td className="num">{l ? `${fmtQty(l.qty)} ${l.unit}` : '—'}</td>
        <td className="c">{l ? <Inv l={l} /> : '—'}</td>
        {tail(j)}
      </tr>), ...rf.map((r, k) => { const j = lines.length + k; return <tr key={`${p.vendor_id}-r${k}`}>
        {head(j)}<td className="c">{mdd(r.date)}</td><td>업체 잔액 환급 입금<small className="iv-pay-co">{won(r.amount)}</small></td><td className="num">—</td><td className="c">—</td>{tail(j)}
      </tr>; })]}</tbody></table>; })}
    <table className="iv-form-tbl">{cols}<tbody><tr className="is-total"><th colSpan={7}>합 계</th><td className="num"><b>{won(hospitalSum(list))}</b></td></tr></tbody></table>
    {big && <div className="iv-inv-big" role="dialog" aria-label="거래명세서" onClick={() => setBig(null)}>{big.map(id => <InvThumb key={id} id={id} />)}<a href={invoiceSrc(big[0])} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>원본 열기</a></div>}</div>;
}
function BankTable({ list }: { list: Pay[] }) {
  // 2026-11-20 사용자: 계좌입금 표는 월말 결제(원장님이 입금할 것)만 — 결제 시 배송은 이미 결제했으니 안 보임
  const rows = bankRows(list);
  if (!rows.length) return null;
  return <><h4 className="iv-paysub">계좌입금</h4><div className="iv-scroll"><table className="iv-form-tbl"><thead><tr><th>업체</th><th className="c">예금주</th><th className="c">은행</th><th className="c">계좌번호</th><th className="num">결제금액</th></tr></thead>
    <tbody>{rows.map(p => <tr key={p.vendor_id} className="is-bank"><td>{p.name}</td><td className="c">{p.holder || '—'}</td><td className="c">{p.bank || '—'}</td><td className="c">{p.account || '—'}</td><td className="num"><b>{won(p.amount)}</b></td></tr>)}</tbody></table></div></>;
}
const bankRows = (list: Pay[]) => list.filter(p => p.amount > 0 && p.timing === 'month' && p.status === '결제 예정' && /계좌/.test(p.payment_method || '')); // 입금 확인한 업체는 계좌입금 표에서 빠짐


type Meta = { closes: Close[] | null; tasks: Task[] | null; plan?: Record<string, string> | null };
const loadErr = (e: unknown) => errText(e) + ((e as { detail?: string })?.detail ? ` (${String((e as { detail?: string }).detail).slice(0, 120)})` : '');
export function StockReport({ shown = true }: { shown?: boolean } = {}) {
  const [tab, setTab] = useState<'month' | 'year'>('month');
  const [month, setMonth] = useState(() => shiftMonth(todayLocal().slice(0, 7), -1));
  const [cmp, setCmp] = useState(() => shiftMonth(todayLocal().slice(0, 7), -2));
  const [year, setYear] = useState(() => todayLocal().slice(0, 4));
  // 2026-12-12 사용자 '조회 기간을 바꿀 때 이전 결과가 섞이지 않게': 받은 자료에 그 기간 이름표(key)를 붙여, 지금 기간과 같을 때만 보여 줌
  const [rep, setRep] = useState<{ key: string; a: MonthRep | null; b: MonthRep | null; ly?: MonthRep | null; perfA: MonthStaff[] | null; perfB: MonthStaff[] | null; book: BookSum | null; bookFail: boolean; meta: Meta | null; at: string } | null>(null);
  const [yr, setYr] = useState<{ key: string; months: (MonthRep | null)[]; perf: (MonthStaff[] | null)[]; list: { id: number; name: string; status?: string; remain_leave?: number | null }[] | null; prev: PrevYear | null; meta: Meta | null; at: string; use: YearUse[] | null; useEx: UseExcluded | null; buy: YearBuy } | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => subscribeInventory(() => setTick(t => t + 1)), []);
  // 예약표·성과·근태를 바꾸면 보고서도 새로(2026-12-31 사용자 '넣었는데' — 열어 둔 보고서가 예전 숫자 그대로였음)
  const [fresh] = useState(() => staleReload(() => setTick(t => t + 1)));
  useEffect(() => { window.addEventListener('staff-data-changed', fresh.changed); return () => window.removeEventListener('staff-data-changed', fresh.changed); }, [fresh]);
  useEffect(() => fresh.show(shown), [fresh, shown]);
  // 홈 화면 앱은 아이패드가 인쇄 창을 막아(2026-12-13) PDF를 직접 만들고, 다 되면 [PDF 공유·저장]을 한 번 더 눌러 공유 창(파일에 저장 · 프린트)
  const [pdf, setPdf] = useState<{ st: 'make' } | { st: 'ready'; blob: Blob; name: string } | { st: 'fail' } | null>(null);
  useEffect(() => setPdf(null), [tab, month, cmp, year, tick]);
  const printNow = async () => {
    if (!isHomeScreenApp()) { window.print(); return; }
    const paper = document.querySelector<HTMLElement>('.iv-report .iv-paper');
    if (!paper) return;
    setPdf({ st: 'make' });
    try {
      const blob = await paperToPdf(paper);
      const name = `${(paper.querySelector('h2')?.textContent || '피부팀 보고').trim()}.pdf`;
      setPdf({ st: 'ready', blob, name });
    } catch { setPdf({ st: 'fail' }); }
  };
  const now = () => new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const today = todayLocal();
  const per = comparePeriod(month, cmp, today);
  const mkey = `${month}|${cmp}`;
  useEffect(() => {
    if (tab !== 'month') return; setError('');
    const lyMonth = `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`;
    const soft = <T,>(p: Promise<T>) => p.then(v => v, () => null);
    Promise.all([
      invGet('/report', { month }).catch(e => { setError(loadErr(e)); return null; }),
      soft(invGet('/report', per.cmpTo ? { month: cmp, to: per.cmpTo } : { month: cmp })),
      per.mid ? Promise.resolve(null) : soft(invGet('/report', { month: lyMonth })), // 중간 집계엔 작년 같은 달(전체)과 견주지 않음
      soft(staffGet('/performance', { month, include_retired: 1 })),
      soft(staffGet('/performance', per.cmpTo ? { month: cmp, include_retired: 1, to: per.cmpTo } : { month: cmp, include_retired: 1 })),
      staffGet('/book/summary', { period: month }).then(r => ({ v: r.kinds as BookSum, fail: false }), () => ({ v: null, fail: true })),
      soft(invGet('/report-meta', { keys: `close:${month},tasks` })),
    ]).then(([a, b, ly, pa, pb, bk, meta]) => setRep({ key: mkey, a, b, ly, perfA: Array.isArray(pa) ? pa : null, perfB: Array.isArray(pb) ? pb : null, book: bk.v, bookFail: bk.fail,
      meta: meta ? { closes: meta[`close:${month}`] || [], tasks: meta.tasks || [] } : null, at: now() }));
  }, [tab, month, cmp, tick]);
  useEffect(() => {
    if (tab !== 'year' || !/^\d{4}$/.test(year)) return; setError('');
    const ms = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    const soft = <T,>(p: Promise<T>) => p.then(v => v, () => null);
    const py = String(Number(year) - 1);
    // 전년도에 등록된 합계(inv_meta year_total, 'M~N월') — 전년도 비교에만(연간 총 구매금액 아래 작은 줄은 2026-12-12 밤 사용자 요청으로 뺌)
    const prevP: Promise<YearSummary | 'fail'> = invGet('/year-total', { year: py }).then((t: { amount: number | null; range?: string | null }) => summaryOf(t), () => 'fail' as const);
    // 아직 안 온 달은 받지 않음(조회 실패와 구분)
    const cur = today.slice(0, 7);
    Promise.all([
      Promise.all(ms.map(m => (m > cur ? Promise.resolve(null) : soft(invGet('/report', { month: m }))))),
      Promise.all(ms.map(m => (m > cur ? Promise.resolve(null) : soft(staffGet('/performance', { month: m, include_retired: 1 }))))),
      soft(staffGet('/list')), prevP,
      soft(invGet('/report-meta', { keys: `close:${year},tasks,plan:${Number(year) + 1}` })),
      soft(invGet('/year-use', year === today.slice(0, 4) ? { year, to: today } : { year })),
      invGet('/buy-year', { year: py }).then((r: { months: BuyMonth[] }) => r.months, () => 'fail' as const),
    ]).then(async ([months, perf, list, prev, meta, use, pb]) => {
      // 전년도 대비: 같은 기간 끝 달이 집계 기준일 중간이면 전년도 그 달을 같은 날까지만 다시 받음
      let buy: YearBuy = pb === 'fail' || prev === 'fail' ? 'fail' : null;
      if (pb !== 'fail' && prev !== 'fail') {
        const curBuy = yearBuyMonths(months, cur, year);
        const rg = curBuy ? yoyPlan(pb, prev, curBuy, year === today.slice(0, 4) ? today : null) : null;
        let cut: BuyMonth = null;
        if (rg && !rg.summary && rg.endDay != null) {
          const mo = `${py}-${String(rg.end + 1).padStart(2, '0')}`, last = new Date(Date.UTC(Number(py), rg.end + 1, 0)).getUTCDate();
          cut = rg.endDay >= last ? pb[rg.end] : await invGet('/report', { month: mo, to: `${mo}-${String(rg.endDay).padStart(2, '0')}` }).then((r: MonthRep) => ({ month: mo, general: r.spend_general, prepaid: r.spend_prepaid, total: r.spend_total }), () => null);
          if (cut === null && rg.endDay < last) buy = 'fail';
        }
        if (buy !== 'fail') buy = curBuy ? { prev: pb, cut, sum: prev } : 'fail';
      }
      setYr({ buy, use: use && Array.isArray(use.items) ? use.items : null, useEx: use?.excluded || null, key: year, months, perf: perf.map(p => (Array.isArray(p) ? p : null)), list: Array.isArray(list) ? list : null, prev: null,
      meta: meta ? { closes: meta[`close:${year}`] || [], tasks: meta.tasks || [], plan: meta[`plan:${Number(year) + 1}`] || null } : null, at: now() });
    });
  }, [tab, year, tick]);
  const saveMeta = async (key: string, value: unknown) => { await invSend('POST', '/report-meta', { key, value }); setTick(t => t + 1); };
  // 출력할 때는 접어 둔 상세도 펼쳐서 같이 나오게(2026-12-12 사용자 '출력 시 필요한 상세 데이터와 미처리 업무 포함') — 연말의 '월별·업체별 상세 거래 보기'만 접힌 그대로(2026-12-13 사용자 '11페이지 너무한 거 아니냐', 달마다 표가 붙어 장이 늘어남)
  useEffect(() => {
    const opened: HTMLDetailsElement[] = [];
    const before = () => document.querySelectorAll<HTMLDetailsElement>('.iv-report details:not([open]):not(.rp-fold-keep)').forEach(d => { d.open = true; opened.push(d); });
    const after = () => { opened.splice(0).forEach(d => { d.open = false; }); };
    window.addEventListener('beforeprint', before); window.addEventListener('afterprint', after);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, []);
  const mr = rep && rep.key === mkey ? rep : null, y = yr && yr.key === year ? yr : null;
  return <div className="sf-wrap iv-wrap iv-report">
    <div className="sf-bar iv-noprint"><Seg label="보고서" value={tab} onChange={setTab} options={[['month', '월말 보고'], ['year', '연말 보고']]} />
      <div className="iv-inline">{tab === 'month' ? <>
        <label className="sf-input"><span>보고 월</span><input type="month" value={month} onChange={e => { const v = e.target.value; if (!v) return; setMonth(v); setCmp(shiftMonth(v, -1)); }} /></label>
        <label className="sf-input"><span>비교 월</span><input type="month" value={cmp} onChange={e => e.target.value && setCmp(e.target.value)} /></label></>
        : <label className="sf-input"><span>연도</span><input type="number" value={year} onChange={e => setYear(e.target.value)} /></label>}
        {pdf?.st === 'ready' ? <button type="button" className="sf-btn is-primary" onClick={() => sharePdf(pdf.blob, pdf.name)}>PDF 공유·저장</button>
          : <button type="button" className="sf-btn is-primary" disabled={pdf?.st === 'make'} onClick={printNow}>{pdf?.st === 'make' ? 'PDF 만드는 중…' : 'PDF로 저장·인쇄'}</button>}</div></div>
    {pdf?.st === 'fail' && <p className="sf-hint is-warn iv-noprint">PDF를 만들지 못했어요. 사파리에서 열어 인쇄해 주세요.</p>}
    {error && <p className="sf-hint is-warn">{error}</p>}
    {tab === 'month' ? (mr ? (mr.a ? <MonthReport a={mr.a} b={mr.b} ly={mr.ly} book={mr.book} team={mr.perfA} bTeam={mr.perfB} mid={per.mid} cmpTo={per.cmpTo} at={mr.at} today={today}
      fails={[...(mr.b ? [] : ['비교 월 재고']), ...(mr.perfA ? [] : ['성과표']), ...(mr.bookFail ? ['예약표'] : []), ...(mr.meta ? [] : ['마감 기록'])]} meta={mr.meta}
      onClose={c => saveMeta(`close:${month}`, c)} onTasks={list => saveMeta('tasks', list)} /> : <p className="sf-hint is-warn">재고·결제 자료를 불러오지 못했어요.</p>) : <LoadingBox />)
      : (y ? <YearReport year={year} months={y.months} perf={y.perf} list={y.list} meta={y.meta} at={y.at} today={today} use={y.use} useEx={y.useEx} buy={y.buy}
        onClose={c => saveMeta(`close:${year}`, c)} onPlan={v => saveMeta(`plan:${Number(year) + 1}`, v)} /> : <LoadingBox />)}
  </div>;
}

export { MG_FROM };
export const managedSum = (rows: { total_managed?: number | null }[]) => rows.reduce((s, r) => s + (Number(r.total_managed) || 0), 0);
export const won = (v: number) => `${Math.round(v).toLocaleString('ko-KR')}원`;
export const diff = (a: number, b: number, f: (v: number) => string) => { const d = a - b; return d === 0 ? '0' : `${d > 0 ? '+' : '−'}${f(Math.abs(d))}`; };
const wonOr = (v: number | null | undefined, miss = '확인 불가') => (v == null ? miss : won(v));
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const mm = (m: string) => `${Number(m.slice(5))}월`;
// 월말·연말 보고: 번호 붙은 흰 카드 섹션(2026-11-08 사용자 지정 '10월 피부팀 월 정리' 형식)
export function Block({ n, title, sub, cls, children }: { n?: number; title: string; sub?: string; cls?: string; children: React.ReactNode }) {
  return <section className={cls ? `iv-block ${cls}` : 'iv-block'}><h3 className={n == null ? 'iv-num is-sub' : 'iv-num'}>{n != null && <i>{n}</i>}{title}{sub && <small>{sub}</small>}</h3>{children}</section>;
}
// 보고서 머리 한 줄: 집계 상태 · 집계 기간 · 조회 기준 · (비교) · (마감 일시)
const stateCls = (state: string) => (state === '마감 완료' ? 'is-done' : state.includes('중간 집계') ? 'is-mid' : 'is-chk');
function StateLine({ state, period, at, cmp, last, noState }: { state: string; period: string; at?: string; cmp?: string; last?: Close | null; noState?: boolean }) {
  return <div className="rp-meta">{!noState && <span className={`rp-state ${stateCls(state)}`}>{state}</span>}<span>집계 기간 {period}</span>{at && <span>조회 기준 {at}</span>}{cmp && <span>비교 {cmp}</span>}
    {last && <span>마감 {new Date(last.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</span>}</div>;
}
type Cell = [string, React.ReactNode, React.ReactNode?, string?];
function SumRow({ cells, cls }: { cells: Cell[]; cls: string }) {
  return <div className={`rp-row ${cls}`}>{cells.map(([label, value, cmpNode, tone], i) => <div key={label} className={i === 0 && cls === 'r1' ? 'is-main' : undefined}>
    <dt>{label}</dt><dd><b className={tone}>{value}</b></dd>{cmpNode ? <dd className="iv-tile-cmp">{cmpNode}</dd> : null}</div>)}</div>;
}
function Fold({ label, children, keep }: { label: string; children: React.ReactNode; keep?: boolean }) {
  return <details className={`rp-fold${keep ? ' rp-fold-keep' : ''}`}><summary>{label}</summary><div>{children}</div></details>;
}
const KIND_CLS: Record<Check['kind'], string> = { plan: 'is-plan', check: 'is-chk', fail: 'is-fail', error: 'is-chk' };
// 마감 확인사항 표(자동) + 직접 등록 업무 + 마감 버튼
function CheckList({ items }: { items: Check[] }) {
  if (!items.length) return null;
  return <div className="iv-scroll"><table className="sf-table rp-chk"><thead><tr><th>구분</th><th>내용</th><th className="c">상태</th></tr></thead>
    <tbody>{items.map((c, i) => <tr key={i}><td>{c.cat}</td><td>{c.text}</td><td className="c"><span className={`rp-st ${KIND_CLS[c.kind]}`}>{KIND_LABEL[c.kind]}</span></td></tr>)}</tbody></table></div>;
}
function TaskTable({ tasks, month, onTasks, readOnly }: { tasks: Task[]; month: string; onTasks?: (list: Task[]) => void; readOnly?: boolean }) {
  const { open, done } = tasksFor(tasks, month);
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ cat: '', text: '', owner: '', due: '' });
  const put = (id: string, patch: Partial<Task>) => onTasks?.(tasks.map(t => (t.id === id ? { ...t, ...patch, ...(patch.status === '완료' ? { done_month: month } : patch.status ? { done_month: undefined } : {}) } : t)));
  const del = async (t: Task) => { if (await askConfirm({ title: '삭제하시겠습니까?', message: t.text, kind: 'delete' })) onTasks?.(tasks.filter(x => x.id !== t.id)); };
  const add = () => { if (!f.text.trim()) return; onTasks?.([...tasks, { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, cat: f.cat.trim() || '기타', text: f.text.trim(), owner: f.owner.trim() || undefined, due: f.due || undefined, status: '확인 필요', month }]); setF({ cat: '', text: '', owner: '', due: '' }); setAdding(false); };
  const row = (t: Task & { carried?: boolean }) => <tr key={t.id}><td>{t.cat}</td><td>{t.text}{t.carried && <small className="rp-carry">{mm(t.month)}에서 이월</small>}</td><td>{t.owner || '—'}</td><td className="c">{t.due ? md(t.due) : '—'}</td>
    <td className="c">{readOnly ? <span className="rp-st is-plan">{t.status}</span> : <select className="rp-sel" value={t.status} onChange={e => put(t.id, { status: e.target.value as Task['status'] })}>{TASK_STATES.map(s => <option key={s}>{s}</option>)}</select>}</td>
    {!readOnly && <td className="c iv-noprint"><button type="button" className="rp-x" aria-label="삭제" onClick={() => del(t)}>×</button></td>}</tr>;
  return <>
    <h4 className="iv-paysub">직접 등록한 업무{!readOnly && <button type="button" className="rp-add iv-noprint" onClick={() => setAdding(v => !v)}>+ 업무 추가</button>}</h4>
    {adding && <div className="rp-form iv-noprint"><input placeholder="구분" value={f.cat} onChange={e => setF({ ...f, cat: e.target.value })} /><input placeholder="확인·처리 내용" value={f.text} onChange={e => setF({ ...f, text: e.target.value })} />
      <input placeholder="담당자" value={f.owner} onChange={e => setF({ ...f, owner: e.target.value })} /><input type="date" value={f.due} onChange={e => setF({ ...f, due: e.target.value })} /><button type="button" className="sf-btn" onClick={add}>추가</button></div>}
    {open.length ? <div className="iv-scroll"><table className="sf-table rp-chk"><thead><tr><th>구분</th><th>확인·처리 내용</th><th>담당자</th><th className="c">처리기한</th><th className="c">상태</th>{!readOnly && <th className="iv-noprint" />}</tr></thead><tbody>{open.map(row)}</tbody></table></div> : !adding && <p className="sf-hint">기록 없음</p>}
    {done.length ? <Fold label={`완료 ${done.length}`}><table className="sf-table rp-chk"><tbody>{done.map(row)}</tbody></table></Fold> : null}
  </>;
}

// 월말 보고 6영역(2026-12-12 사용자 승인 시안 → 같은 날 '재고·사용량 아래로'): ① 월간 결산 요약(3줄) ② 예약표 ③ 직원 근태·관리 실적(합계 줄) ④ 재고·사용량(상세 보기) ⑤ 입고·결제 내역 ⑥ 마감 확인사항
// team/bTeam: undefined = 성과를 넘기지 않음(예전 숫자 그대로) · null = 조회 실패(0으로 보이지 않게 '확인 불가')
export function MonthReport({ a, b, ly, book, team, bTeam, mid = false, cmpTo = null, at, today, fails = [], meta, onClose, onTasks, detail = false }: {
  a: MonthRep; b: MonthRep | null; ly?: MonthRep | null; book?: BookSum | null; team?: MonthStaff[] | null; bTeam?: MonthStaff[] | null; mid?: boolean; cmpTo?: string | null; at?: string; today?: string;
  fails?: string[]; meta?: Meta | null; onClose?: (c: Omit<Close, 'at'>) => void; onTasks?: (list: Task[]) => void; detail?: boolean }) {
  const [inv, setInv] = useState(detail); // detail: 재고 상세를 펼친 채로 시작(테스트용)
  const ml = (m: string) => `${m.slice(0, 4)}년 ${Number(m.slice(5))}월`;
  const perfOf = (r: MonthRep, t: MonthStaff[] | null | undefined) => (t === undefined ? { days: r.month < MG_FROM ? r.open_days : r.open_days, mg: r.patients } : { days: recordDays(r.month, r.open_days, t, r.off_days), mg: managedOf(r.month, r.patients, t, r.off_patients) });
  const pa = perfOf(a, team), pb = b ? perfOf(b, bTeam) : null;
  const list = a.payments ? traded(a.payments) : null;
  const totalBuy = a.spend_total; // 2026-12-12 사용자: 총 구매금액 = 이달에 산 금액(환급 입금은 빼지 않고 따로 칸)
  const ended = !mid && !!a.as_of;
  const figures: Figures = { total_buy: totalBuy, done: a.pay_done ?? null, due: a.pay_due ?? null, general: a.spend_general, prepaid: a.spend_prepaid, refund: a.bal_refund || 0, record_days: pa.days, patients: pa.mg, in_count: a.in_count, no_invoice: a.no_invoice };
  const st = reportState(ended, meta?.closes, figures);
  const cmpName = b ? (mid && cmpTo ? periodLabel(b.month, cmpTo) : mm(b.month)) : '';
  const sameBasis = b ? (a.month >= MG_FROM) === (b.month >= MG_FROM) : false; // 11월 전후는 관리 인원 기준이 달라 증감을 내지 않음
  const lyOn = !!ly && (ly.spend_total || 0) > 0;
  const checks = monthChecks({ payments: list, totalBuy, payTableTotal: list ? hospitalSum(list) : null, noAmount: a.no_amount, perf: team ?? null, fails, diffs: st.diffs });
  const blocking = checks.some(c => c.kind === 'fail' || (c.kind === 'error' && c.cat !== '마감 후 변경'));
  const need = checks.filter(c => c.kind === 'check').length;
  // 잔여연차: 마감한 보고서는 마감 당시 값, 아니면 현재 기준(과거 달도 역산하지 않음)
  const snap = st.last?.staff ? new Map(st.last.staff.map(x => [x.id, x.remain_leave])) : null;
  const rows = (team || []).filter(x => !x.status || x.status === 'active' || (x.work_days || 0) > 0 || x.total_managed != null);
  const tsum = (k: keyof MonthStaff) => { const v = rows.filter(x => x[k] != null); return v.length ? Math.round(v.reduce((t, x) => t + Number(x[k]), 0) * 10) / 10 : null; };
  const close = async () => {
    if (need && !await askConfirm({ title: `확인 필요 ${need}건이 남아 있어요`, message: '이대로 마감할까요?', kind: 'ask' })) return;
    onClose?.({ figures, basis: a.month >= MG_FROM ? '성과표·예약표 + 팀장 근무 안 한 날 재고체크' : '일일재고 기준', staff: rows.map(x => ({ id: x.id, name: x.name, remain_leave: x.remain_leave ?? null })) });
  };
  const names = Array.from(new Set([...a.usage, ...(b?.usage || [])].map(u => u.name)));
  const stockOf = (id: number) => a.stock?.find(s => s.id === id), keepOf = (id: number) => a.prepaid?.find(s => s.id === id);
  const stockWhen = a.as_of ? `${md(a.as_of)} 기준` : '현재 기준';
  let n = 0;
  return <article className="iv-paper">
    <h2>{ml(a.month)} 피부팀 월말 보고</h2>
    <StateLine state={st.state} period={periodLabel(a.month, mid ? today || null : null)} at={at} cmp={b ? (mid && cmpTo ? periodLabel(b.month, cmpTo) : ml(b.month)) : undefined} last={st.last} />
    <Block n={++n} title="월간 결산 요약">
      {/* 2026-12-13 사용자: 소제목 + 얇은 선으로 두 묶음, 캡슐 라벨·세로선 없음, 총 구매금액만 크게, 보조 구매 줄은 작게, 명세서 미등록은 아래 한 줄 */}
      <div className="rp-msum">
        <h4 className="rp-msub">구매 및 결제 현황</h4>
        <div className="rp-m3">
          <div className="is-main"><span>총 구매금액</span><b>{won(totalBuy)}</b>{lyOn && !mid && <small>작년 {mm(ly!.month)} 대비 {diff(totalBuy, ly!.spend_total, won)}</small>}</div>
          <div><span>결제 완료</span><b>{wonOr(a.pay_done)}</b></div>
          <div><span>결제 예정</span><b className={(a.pay_due || 0) > 0 ? 'is-due' : undefined}>{wonOr(a.pay_due)}</b></div>
        </div>
        <div className="rp-m3 rp-mminor">
          <div><span>일반 구매</span><b>{won(a.spend_general)}</b>{b && <small>{cmpName} 대비 {diff(a.spend_general, b.spend_general, won)}</small>}</div>
          <div><span>선결제 신규 구매</span><b>{won(a.spend_prepaid)}</b>{b && <small>{cmpName} 대비 {diff(a.spend_prepaid, b.spend_prepaid, won)}</small>}</div>
          <div><span>환급 입금</span><b>{won(a.bal_refund || 0)}</b></div>
        </div>
        <h4 className="rp-msub is-line">피부팀 운영 실적</h4>
        <div className="rp-m3">
          <div><span>관리 인원</span><b>{pa.mg == null ? '확인 불가' : `${pa.mg}명`}</b>{perDay(pa.mg, pa.days) != null && <small>일평균 {perDay(pa.mg, pa.days)}명</small>}{sameBasis && pb && pb.mg != null && pa.mg != null && <small>{cmpName} 대비 {diff(pa.mg, pb.mg, v => `${v}명`)}</small>}</div>
          <div><span>기록일수</span><b>{pa.days == null ? '확인 불가' : `${pa.days}일`}</b></div>
          <div><span>입고 건수</span><b>{a.in_count}건</b></div>
        </div>
        {a.no_invoice > 0 && <p className="rp-mnote">거래명세서 미등록 {a.no_invoice}건</p>}
      </div>
      <Fold label="집계 기준">총 구매금액 = 이달에 구매가 잡힌 금액(카드·온라인 = 주문일, 월말 결제 = 입고일, 선결제 = 결제일), 환급 입금은 따로 · 결제 완료·결제 예정 = 이달 구매 건의 지금 결제 상태 · 기록일수 = {a.month >= MG_FROM ? '성과 관리 수가 집계에 들어간 날(같은 날 여러 명은 1일, 모두 0·빈칸인 날 제외) + 팀장이 근무하지 않은 날 중 재고체크 인원이 있는 날' : '일일재고에 피부관리 인원이 있는 날'} · 관리 인원 = {a.month >= MG_FROM ? '성과표·예약표 관리 수 합 + 팀장이 근무하지 않은 날(상담·휴무·연차 등)의 재고체크 총 피부관리 인원' : '일일재고 피부관리 인원 합'} · 사용량 = 이달 시작 재고 + 이달 입고 − 이달 끝 재고{mid ? ` · 비교 = ${cmpName}` : ''}</Fold>
    </Block>
    {bookHasAny(book) && <Block n={++n} title="예약표 집계"><BookSummary sum={book!} wide /></Block>}
    <Block n={++n} title="직원 근태·관리 실적" sub={`${mid ? periodLabel(a.month, today || null) : mm(a.month)} · ${snap ? '잔여연차는 마감 당시' : `잔여연차는 현재 기준(${today ? md(today) : '오늘'} 조회)`}`}>
      {team === null ? <p className="sf-hint is-warn">성과표를 불러오지 못했어요.</p> : !rows.length ? <p className="sf-hint">기록 없음</p> : <div className="iv-scroll"><table className="sf-table iv-year"><thead><tr><th>직원</th><th className="num">근무일수</th><th className="num">실근무시간</th><th className="num">관리 수</th><th className="num">시간당 관리 수</th><th className="num">지정 환자 수</th><th className="num">이달 사용연차</th><th className="num">{snap ? '잔여연차(마감 당시)' : '잔여연차(현재 기준)'}</th></tr></thead>
        <tbody>{rows.map(x => { const rl = snap ? snap.get(x.id) : x.remain_leave; return <tr key={x.id}><td><b>{x.name}</b></td><td className="num">{x.work_days ? `${x.work_days}일` : '—'}</td><td className="num">{x.total_hours != null ? `${x.total_hours}시간` : '—'}</td><td className="num">{x.total_managed != null ? `${x.total_managed}명` : '—'}</td><td className="num">{x.avg_managed != null ? `${x.avg_managed}명` : '—'}</td><td className="num">{x.total_designated != null ? `${x.total_designated}명` : '—'}</td><td className="num">{x.leave_used ? `${x.leave_used}일` : '—'}</td><td className="num"><b>{rl != null ? `${rl}일` : '—'}</b></td></tr>; })}
          {(() => { const h = tsum('total_hours'), g = tsum('total_managed'); return <tr className="iv-total-row"><td>직원 합계</td><td className="num">{tsum('work_days') ? `${tsum('work_days')}일` : '—'}</td><td className="num">{h != null ? `${h}시간` : '—'}</td><td className="num">{g != null ? `${g}명` : '—'}</td>
            <td className="num">{g != null && h ? `${Math.round((g / h) * 10) / 10}명` : '—'}</td><td className="num">{tsum('total_designated') != null ? `${tsum('total_designated')}명` : '—'}</td><td className="num">{tsum('leave_used') ? `${tsum('leave_used')}일` : '—'}</td><td className="num">—</td></tr>; })()}</tbody></table></div>}
    </Block>
    <Block n={++n} title="재고·사용량 현황" sub="하루 평균 사용량">
      {!names.length ? <p className="sf-hint">기록 없음</p> : <div className="iv-scroll"><table className="sf-table"><thead><tr><th>품목</th><th className="num">{b ? (mid && cmpTo ? periodLabel(b.month, cmpTo) : mm(b.month)) : '비교'} 일평균</th><th className="num">{mid ? periodLabel(a.month, today || null) : mm(a.month)} 일평균</th>
        {inv && <><th className="num">{mm(a.month)} 사용량</th><th className="num">원내 재고</th><th className="num">업체 보관</th></>}</tr></thead>
        <tbody>{names.map(nm => { const x = a.usage.find(u => u.name === nm), yy = b?.usage.find(u => u.name === nm); const unit = (x || yy)!.stock_unit; const id = (x || yy)!.id, s = stockOf(id), k = keepOf(id);
          const mo = isModeling(nm);
          return <tr key={nm}><td>{nm} <small>{mo ? '명/일' : `${unit}/일`}</small></td>
            <td className="num">{!b ? <small>확인 불가</small> : mo ? (yy ? peopleText(yy.people, b.open_days) : <small>기록 없음</small>) : yy?.per_day != null ? perDayText(b.open_days ? yy.used / b.open_days : yy.per_day, unit) : <small>기록 없음</small>}</td><td className="num">{mo ? (x ? <b>{peopleText(x.people, a.open_days)}</b> : <small>기록 없음</small>) : x?.per_day != null ? <b>{perDayText(a.open_days ? x.used / a.open_days : x.per_day, unit)}</b> : <small>기록 없음</small>}</td>
            {/* 모델링팩 당월 사용량 = 사용 인원 합 'N명'(2026-12-31 사용자 '남은 팩이 기준이 아니라 인원수' — 일평균과 같은 인원, 원내·업체 보관은 kg 그대로) */}
            {inv && <><td className="num">{mo ? (x ? (x.people != null ? `${cm(x.people)}명` : '—') : <small>기록 없음</small>) : x ? `${qtyText(x.used, unit)}${unit}` : <small>기록 없음</small>}</td><td className="num">{s ? `${qtyText(s.hospital_stock, unit)}${unit}` : <small>기록 없음</small>}</td>
              <td className="num">{k ? `${qtyText(k.vendor_stock, k.stock_unit)}${k.stock_unit}` : <small>해당 없음</small>}</td></>}</tr>; })}</tbody></table></div>}
      {names.length ? <button type="button" className="rp-more iv-noprint" onClick={() => setInv(v => !v)}>{inv ? '재고 상세 접기 ˄' : '재고 상세 보기 ˅'}</button> : null}
      {inv && <p className="rp-note">원내 재고·업체 보관 = {stockWhen}{a.count_date ? ` · 최근 재고조사 ${md(a.count_date)}` : ' · 재고조사 기록 없음'} · 일평균 = 사용량 ÷ 피부관리 인원이 있는 날</p>}
    </Block>
    {list && <Block n={++n} title="입고·결제 내역">
      <PayTable list={list} month={a.month} />
      <BankTable list={list} />
      <h4 className="iv-paysub">결제 요약</h4>
      {(() => { const bal = list.reduce((x, p) => x + (p.bal_used || 0), 0), why = list.find(p => p.bal_used) ? balLabel(list.find(p => p.bal_used)!) : '';
        const total = hospitalSum(list);
        return <div className="iv-scroll"><table className="iv-form-tbl"><thead><tr>{bal > 0 && <><th className="c">구매 금액</th><th className="c">{why}</th></>}<th className="c">총 구매금액</th><th className="c">결제 완료</th><th className="c">결제 예정</th>{a.pay_leader ? <th className="c">팀장 결제</th> : null}</tr></thead>
          <tbody><tr>{bal > 0 && <><td className="num">{won(total + bal)}</td><td className="num">−{won(bal)}</td></>}<td className="num"><b>{won(total)}</b></td><td className="num is-done">{won(a.pay_done || 0)}</td><td className="num is-due">{won(a.pay_due || 0)}</td>{a.pay_leader ? <td className="num iv-leader-amt">{won(a.pay_leader)}</td> : null}</tr></tbody></table></div>; })()}
    </Block>}
    <Block n={++n} title="마감 확인사항" sub={checks.length ? [...new Set(checks.map(c => c.kind))].map(k => `${KIND_LABEL[k]} ${checks.filter(c => c.kind === k).length}건`).join(' · ') : undefined}>
      {checks.length ? <CheckList items={checks} /> : <p className="sf-hint">{fails.length ? '' : '확인 필요 사항 없음'}</p>}
      {meta ? <TaskTable tasks={meta.tasks || []} month={a.month} onTasks={onTasks} /> : null}
      {onClose && ended && st.state !== '마감 완료' && <div className="rp-close iv-noprint"><span>{blocking ? '확인 불가·집계 오류를 먼저 정리해야 마감할 수 있어요' : st.state === '재확인 필요' ? '마감 뒤 숫자가 바뀌었어요' : ''}</span>
        <button type="button" className="sf-btn is-primary" disabled={blocking || !meta} onClick={close}>{st.state === '재확인 필요' ? '다시 마감' : '마감 완료로 저장'}</button></div>}
    </Block>
    <p className="iv-foot">출력 {new Date().toLocaleString('ko-KR')} · 집계 기준일 {a.as_of ? md(a.as_of) : today ? md(today) : '—'} · {st.state}</p>
  </article>;
}

// 2026-12-15 사용자: 일평균·지정률은 소수점 한 자리로 통일(4 → 4.0), 숫자는 천 단위 쉼표(2,469.3 · 1,088)
const f1 = (v: number) => v.toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const cm = (v: number | null | undefined) => v == null ? '—' : v.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
export const perDayOf = (v: number | null, days: number) => v != null && days ? f1(Math.round((v / days) * 10) / 10) : '—';
// 지정률 = 지정 환자 수 ÷ 지정 환자 수를 적은 날(0명 포함, 미입력 제외)의 관리 수 × 100 — 분자는 표의 '지정 환자' 칸 그대로(사용자 지정 2026-12-15)
export const rateOf = (dg: number | null, mg: number) => dg != null && mg ? f1(Math.round((dg / mg) * 1000) / 10) : '—';
// 직원별 한 해 합계: 달마다의 성과를 더함 — 그 해에 기록이 있으면 퇴사한 직원도(2026-12-12 사용자 '실제 재직 기간의 실적'), 지정 환자 수·시간은 적힌 값만
export type YearStaff = { id: number; name: string; remain_leave: number | null; work_days: number; hours: number | null; managed: number | null; designated: number | null; leave_used: number; consult: number; sat_off: number; early_leave: number; unpaid: number; mg_days: number; rate_mg: number; rate_dg: number };
type StaffRow = { id: number; name: string; status?: string; remain_leave?: number | null };
type PerfKey = 'total_hours' | 'total_managed' | 'total_designated' | 'work_days' | 'leave_used' | 'consult_count' | 'sat_off_count' | 'early_leave_count' | 'unpaid_count' | 'mg_days' | 'rate_managed' | 'rate_designated';
type PerfMonth = ({ id: number; name?: string; status?: string; remain_leave?: number | null } & Partial<Record<PerfKey, number | null>>)[];
export function yearStaff(list: StaffRow[], perf: (PerfMonth | null)[]): YearStaff[] {
  const ids = new Map<number, StaffRow>(list.map(x => [x.id, x]));
  for (const m of perf) for (const r of m || []) if (!ids.has(r.id) && ((r.work_days || 0) > 0 || r.total_managed != null)) ids.set(r.id, { id: r.id, name: r.name || '', status: r.status, remain_leave: r.remain_leave });
  return [...ids.values()].filter(x => {
    const rows = perf.map(m => m?.find(r => r.id === x.id)).filter(Boolean) as PerfMonth[number][];
    return !x.status || x.status === 'active' || rows.some(r => (r.work_days || 0) > 0 || r.total_managed != null);
  }).map(x => {
    const rows = perf.map(m => m?.find(r => r.id === x.id)).filter(Boolean) as PerfMonth[number][];
    const add = (k: PerfKey) => Math.round(rows.reduce((t, r) => t + (r[k] || 0), 0) * 10) / 10;
    const known = (k: PerfKey) => (rows.some(r => r[k] != null) ? add(k) : null);
    return { id: x.id, name: x.name, remain_leave: x.remain_leave ?? null, work_days: add('work_days'), hours: known('total_hours'), managed: known('total_managed'), designated: known('total_designated'),
      leave_used: add('leave_used'), consult: add('consult_count'), sat_off: add('sat_off_count'), early_leave: add('early_leave_count'), unpaid: add('unpaid_count'),
      mg_days: add('mg_days'), rate_mg: add('rate_managed'), rate_dg: add('rate_designated') };
  });
}

const n0 = (v: number) => Math.round(v).toLocaleString('ko-KR');
// 연말 보고의 달 자료 → 전년도 비교용 달 구매금액(지난 달을 못 받았으면 null = 조회 실패)
export function yearBuyMonths(months: (MonthRep | null)[], cur: string, year: string): BuyMonth[] | null {
  const out: BuyMonth[] = [];
  for (let i = 0; i < 12; i++) {
    const mo = `${year}-${String(i + 1).padStart(2, '0')}`, r = months[i];
    if (!r) { if (mo <= cur) return null; out.push(null); continue; }
    out.push({ month: mo, general: r.spend_general || 0, prepaid: r.spend_prepaid || 0, total: r.spend_total || 0 });
  }
  return out;
}
const sgn = (v: number, f: (n: number) => string) => (v > 0 ? `+${f(v)}` : v < 0 ? `−${f(-v)}` : f(0));
const wonS = (v: number) => sgn(v, x => `${n0(x)}원`);
// 전년도 대비 구매 현황 v2(2026-12-12 밤 사용자): 같은 카드 아래 얇은 선 + 소제목(오른쪽 비교 기간) → 전년도 총 구매금액 · 당해 연도 비교 기간 구매금액 · 전년 대비 증감률(아래 증감액) 3칸. 유형별 표 없음, 좋고 나쁨 색 없음.
export function YoyBuy({ year, buy, plan, total }: { year: number; buy?: YearBuy; plan: YoyPlan | null; total: YoyTotal | null }) {
  const head = (side?: React.ReactNode) => <div className="rp-yoy-h"><h4 className="iv-paysub">전년도 대비 구매 현황</h4>{side}</div>;
  if (buy === 'fail') return <div className="rp-yoy">{head()}<p className="sf-hint is-warn">조회 실패</p></div>;
  if (!plan || !total) return <div className="rp-yoy">{head()}<p className="sf-hint">비교 자료 없음</p></div>;
  // 2026-12-24 사용자 그림 '1번에서 2번처럼': 두 해 구매금액 아래 길이 막대(큰 쪽 = 100%) · 전년 대비는 증감액 크게 + 'N% 감소/증가'
  const top = Math.max(total.prev, total.cur, 1), w = (v: number) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`;
  const chg = total.rate == null ? '—' : total.rate === 0 ? '변화 없음' : `${Math.abs(total.rate).toFixed(1)}% ${total.rate < 0 ? '감소' : '증가'}`;
  return <div className="rp-yoy">{head() /* 2026-12-24 사용자 '비교 기간 … 문장 삭제' */}
    <div className="rp-yoy2"><div><span>{year - 1}년 구매금액</span><b>{n0(total.prev)}원</b><i className="rp-yoy-bar is-prev"><em style={{ width: w(total.prev) }} /></i></div>
      <div><span>{year}년 구매금액</span><b>{n0(total.cur)}원</b><i className="rp-yoy-bar is-cur"><em style={{ width: w(total.cur) }} /></i></div>
      <div><span>전년 대비</span><b>{wonS(total.diff)}</b><small>{chg}</small></div></div>
  </div>;
}
// 소진율 = 연간 사용량 ÷ (연초 원내 재고 + 연간 원내 입고량) × 100 — 분모 0·연초 재고가 마이너스(기록 부족)면 확인 불가, 100% 넘어도 보정하지 않음
export function burnOf(use: YearUse[] | null | undefined, id: number): number | null {
  const u = use?.find(x => x.id === id); if (!u || u.used == null) return null;
  const base = u.opening + u.in_qty; if (u.opening < 0 || !(base > 0)) return null;
  return Math.round((u.used / base) * 1000) / 10;
}
// 업체별 연간 구매 비중(2026-12-12 사용자: 브랜드 칸이 없으니 업체별로) — 도넛 + 아래 목록, 금액 = 6번 표와 같은 업체 구매금액(업체 잔액 차감 뺀 값, 팀장 결제 제외)
const SHARE_HUES = ['#4a78b8', '#d27c48', '#2a9e86', '#c99a2e', '#cf6c98', '#6a5ec8']; // dataviz validate_palette 통과(밝은 바탕) — 7번째부터는 '기타' 회색
const SHARE_REST = '#b7bcc4';
export function VendorShare({ list, total }: { list: { name: string; amount: number; leader: boolean }[]; total: number }) {
  const rows = list.filter(v => !v.leader && v.amount > 0).sort((a, b) => b.amount - a.amount);
  const sum = rows.reduce((t, v) => t + v.amount, 0);
  if (!rows.length || sum <= 0) return <p className="sf-hint">기록 없음</p>;
  const pct = (a: number) => Math.round((a / sum) * 1000) / 10;
  const top = rows.slice(0, SHARE_HUES.length), rest = rows.slice(SHARE_HUES.length).reduce((t, v) => t + v.amount, 0);
  const slices = [...top.map((v, i) => ({ name: v.name, amount: v.amount, color: SHARE_HUES[i] })), ...(rest > 0 ? [{ name: '기타', amount: rest, color: SHARE_REST }] : [])];
  const R0 = 58, W = 16, C = 2 * Math.PI * R0, gap = slices.length > 1 ? 2 : 0;
  let off = 0;
  return <div className="rp-share">
    <div className="rp-donut"><svg viewBox="0 0 150 150" role="img" aria-label="업체별 연간 구매 비중">
      <circle cx="75" cy="75" r={R0} fill="none" stroke="#eef0f3" strokeWidth={W} />
      {slices.map(sl => { const len = (sl.amount / sum) * C, el = <circle key={sl.name} cx="75" cy="75" r={R0} fill="none" stroke={sl.color} strokeWidth={W}
        strokeDasharray={`${Math.max(len - gap, 0.5)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 75 75)"><title>{`${sl.name} ${n0(sl.amount)}원 · ${pct(sl.amount)}%`}</title></circle>; off += len; return el; })}
    </svg><div className="rp-donut-c"><span>총 구매금액</span><b>{n0(total)}원</b></div></div>
    <ul className="rp-share-list"><li className="rp-share-h" aria-hidden="true"><i /><span>업체명</span><b>구매금액</b><em>비중</em></li>{rows.map((v, i) => <li key={v.name}><i style={{ background: SHARE_HUES[i] || SHARE_REST }} /><span>{v.name}</span><b>{n0(v.amount)}원</b><em>{pct(v.amount)}%</em></li>)}</ul>
    {sum !== Math.round(total) && <p className="sf-hint is-warn">업체 합계 {n0(sum)}원 · 총 구매금액과 {n0(Math.abs(total - sum))}원 차이 · 집계 확인 필요</p>}
  </div>;
}
// 연말 ⑤ 사용량 검증(2026-12-13 사용자, 읽기만 — 기록을 고치지 않음): 품목마다 달별 사용량(월말 보고) · 월별 합계 · 연간 합산(사용 기록 직접) · 의심 줄
const FLAG_LABEL: Record<UseFlag['kind'], string> = { dup: '중복 의심', unit: '단위 확인', odd: '단위 확인', period: '기간 확인' };
function flagText(f: UseFlag) {
  if (f.kind === 'dup') return `${md(f.date)} · ${f.daily ? '같은 마감일 사용 기록' : '같은 날·수량·메모 출고'} ${f.n}줄 · 합 ${fmtQty(f.qty)}`;
  if (f.kind === 'unit') return `${md(f.date)} · 수량 ${fmtQty(f.qty)} · 재고 증감 ${fmtQty(f.delta ?? 0)}`;
  if (f.kind === 'odd') return `${md(f.date)} · 수량 ${fmtQty(f.qty)} · 평소(중앙값 ${fmtQty(f.median ?? 0)})의 10배 넘음`;
  return `${md(f.date)} 기록 · 마감일 ${f.daily_date ? md(f.daily_date) : '—'} · 수량 ${fmtQty(f.qty)}`;
}
const CHECK_LABEL: Record<UseCheckKind, string> = { dup_past: '거래명세서 중복', dup_unsure: '같은 날·수량 입고 · 같은 거래인지 확인', no_opening: '기초 재고 없음', opening_neg: '전년도 기말 재고 확인', no_count: '재고조사 없음', count_neg: '첫 조사 재고 확인', pre_neg: '첫 조사 이전 사용량 음수', used_neg: '사용량 음수', burn_den: '소진율 분모 0', burn_high: '소진율 100% 초과', days_zero: '진료일 0' };
const MODE_LABEL = { carry: '전년도 이월', new: '새 품목 · 기초 0', first: '기초 0 가정', none: '기초 재고 없음' } as const;
function calcText(r: YearUse) {
  const q = (v: number | null | undefined) => (v == null ? '—' : fmtQty(v));
  const head = `${r.mode ? MODE_LABEL[r.mode] : ''} · 기초 ${q(r.opening)} · 입고 ${q(r.real_in)}${r.past_in ? ` + 지난 기록 ${q(r.past_in)}` : ''} · 기말 ${q(r.closing)}`;
  const first = r.mode === 'first' && r.since ? ` · 첫 조사 ${md(r.since)} ${q(r.count)} → 이전 ${q(r.pre)} · 이후 ${q(r.post)}` : '';
  const mg = r.merged?.length ? ` · 같은 명세서 한 번만 ${r.merged.map(m => `${md(m.date)} ${q(m.qty)}`).join(', ')}` : '';
  return `${head}${first}${mg} · 연간 ${q(r.used)}${r.burn != null ? ` · 소진율 ${r.burn}%` : ''}${r.clinic_days != null ? ` · 진료일 ${r.clinic_days}일${r.rec_from ? `(${md(r.rec_from)}부터)` : ''}` : ''}`;
}
function UseCheck({ items, rowsM, ex }: { items: ({ name: string; unit: string; rec: YearUse | null } & ItemYearUse)[]; rowsM: { m: string; r: MonthRep | null; future: boolean }[]; ex: UseExcluded | null }) {
  const shown = rowsM.map((x, i) => [x, i] as const).filter(([x]) => !x.future);
  return <div className="rp-usecheck">
    <div className="iv-scroll"><table className="sf-table rp-tight"><thead><tr><th>품목</th><th>달별 사용량</th><th className="num">월별 합계</th><th className="num">연간 합산</th><th>확인</th></tr></thead>
      <tbody>{items.filter(it => it.mismatch || it.rec?.flags?.length || it.rec?.checks?.length).map(it => { const fl = it.rec?.flags || []; const kinds = [...new Set(fl.map(f => FLAG_LABEL[f.kind]))]; const ck = it.rec?.checks || [];
        return <tr key={it.name}><td>{it.name} <small>{it.unit}</small></td>
          <td className="rp-mlist">{shown.map(([x, i]) => { const v = x.r ? x.r.usage.find(u => u.name === it.name)?.used || 0 : null; return <span key={x.m} className={it.badMonths.includes(i) || v == null ? 'is-warn' : undefined}>{Number(x.m.slice(5))}월 {v == null ? '조회 실패' : fmtQty(v)}</span>; })}</td>
          <td className="num">{fmtQty(it.repSum)}</td><td className="num">{it.rec && it.rec.used != null ? fmtQty(it.rec.used) : <small>확인 불가</small>}</td>
          <td className="rp-chkcell">{it.mismatch || kinds.length || ck.length ? <span className="is-warn">{[...(it.mismatch ? ['합계 차이'] : []), ...[...new Set(ck.map(c => CHECK_LABEL[c.kind]))], ...kinds.map(k => `${k} ${fl.filter(f => FLAG_LABEL[f.kind] === k).length}`)].join(' · ')}</span> : '이상 없음'}</td></tr>; })}</tbody></table></div>
    <ul className="rp-flaglist">{items.filter(it => it.rec && (it.mismatch || it.rec.flags?.length || it.rec.checks?.length)).map(it => <li key={`f${it.name}`}><b>{it.name}</b>{calcText(it.rec!)}</li>)}</ul>
    {items.some(it => it.rec?.checks?.length) && <ul className="rp-flaglist">{items.flatMap(it => (it.rec?.checks || []).map((c, k) => <li key={`${it.name}c${k}`}><b>{it.name}</b><span className="rp-st is-chk">{CHECK_LABEL[c.kind]}</span>{c.date ? `${md(c.date)} · ` : ''}{c.qty != null ? fmtQty(c.qty) : ''}</li>))}</ul>}
    {items.some(it => it.rec?.flags?.length) && <ul className="rp-flaglist">{items.flatMap(it => (it.rec?.flags || []).map((f, k) => <li key={`${it.name}${k}`}><b>{it.name}</b><span className="rp-st is-chk">{FLAG_LABEL[f.kind]}</span>{flagText(f)}</li>))}</ul>}
    <p className="rp-note">연간 사용량 = 기초 재고 + 연간 입고(거래명세서 지난 기록 포함) − 기말 재고 · 기초 재고 기록이 없으면 0 + 첫 재고조사까지 입고 − 첫 조사 재고, 그 뒤 첫 조사 재고 + 입고 − 기말 재고 · 월별 합계는 월말 보고 기준 · 하루 평균 = 연간 사용량 ÷ 기록 시작 달(이월 품목은 1월)부터 집계일까지 진료일(일요일·공휴일·병원휴무 제외){ex && (ex.nondaily || ex.sample) ? ` · 집계 제외 출고: ${[ex.nondaily ? `일일재고 품목 아님 ${ex.nondaily}건` : '', ex.sample ? `0원 샘플 ${ex.sample}건` : ''].filter(Boolean).join(' · ')}` : ''}</p>
  </div>;
}
// 연말 보고(2026-12-12 사용자 승인 시안 → 같은 날 사용자 그림: 결제 완료·미결제 잔액·기록일수·지정 환자 수·명세서 미등록 칸과 '연말 미처리 업무' 삭제, 재고·사용량은 직원 아래로): ① 연간 결산 요약 ② 월별 운영 비교 ③ 직원별 ④ 연간 재고·사용량 ⑤ 연간 입고·결제 ⑥ 다음 해 운영 계획
// 예약표 집계는 월말에만(2026-12-31 사용자 그림 '월간에만 표시')
// months[i] = null: 아직 안 온 달이거나 조회 실패(today로 구분), perf[i] = null: 성과 조회 실패·아직 안 온 달
export function YearReport({ year, months, perf, list, meta, at, today, use, useEx, buy, onClose, onPlan }: {
  year: string; months: (MonthRep | null)[]; perf?: (MonthStaff[] | null)[]; list?: StaffRow[] | null; meta?: Meta | null; at?: string; today?: string; use?: YearUse[] | null; useEx?: UseExcluded | null; buy?: YearBuy;
  onClose?: (c: Omit<Close, 'at'>) => void; onPlan?: (v: Record<string, string>) => void }) {
  const cur = (today || `${year}-12-31`).slice(0, 7);
  const ms = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const pf = perf || ms.map(() => undefined as unknown as MonthStaff[] | null);
  const rowsM = ms.map((m, i) => {
    const r = months[i] || null, p = perf ? perf[i] : undefined;
    const future = m > cur, mid = m === cur;
    const has = !!r && (r.spend_total || r.in_count || r.patients || r.usage.length || r.payments?.some(x => x.amount > 0 || (x.lines?.length ?? 0) > 0));
    // 연말 ① 피부관리 인원 = 1~12월 모두 성과표(예약표 포함) 관리 수 합(2026-12-25 사용자) + 팀장이 근무하지 않은 날(상담·휴무·연차 등)의 재고체크 총 피부관리 인원(2026-12-31 사용자),
    // 성과나 재고체크를 못 받은 달은 null(월말 보고 10월 이전은 일일재고 그대로)
    const days = r ? (p === undefined ? r.open_days : recordDays(m, r.open_days, p, r.off_days)) : null, mg = r ? (p === undefined ? r.patients : p && r.off_patients !== null ? managedSum(p) + (r.off_patients || 0) : null) : null;
    const tag = future ? '아직' : !r ? '조회 실패' : mid ? '중간 집계' : !has && !days ? '기록 없음' : '';
    return { m, r, p, future, mid, has, days, mg, dg: p === undefined ? null : designatedOf(p ?? null), hrs: p === undefined ? null : hoursOf(p ?? null), tag };
  });
  const live = rowsM.filter(x => x.r && !x.future);
  const S = (f: (x: typeof rowsM[number]) => number | null | undefined) => { const v = live.map(f).filter((n): n is number => n != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) * 10) / 10 : null; };
  const yearEnded = cur > `${year}-12`;
  const sumR = (k: 'spend_total' | 'spend_general' | 'spend_prepaid' | 'in_count' | 'bal_refund' | 'pay_done' | 'pay_due' | 'no_invoice') => S(x => x.r![k] ?? 0) ?? 0;
  const rec = S(x => x.days), mg = S(x => x.mg), dg = S(x => x.dg);
  const figures: Figures = { total_buy: sumR('spend_total'), done: sumR('pay_done'), due: sumR('pay_due'), general: sumR('spend_general'), prepaid: sumR('spend_prepaid'), refund: sumR('bal_refund'), record_days: rec, patients: mg, designated: dg, in_count: sumR('in_count'), no_invoice: sumR('no_invoice') };
  // 전년도 대비 구매 현황 — 연간 결산(1~12월 전체)과 따로, 같은 기간만
  const curBuy = yearBuyMonths(months, cur, year);
  const yplan = buy && buy !== 'fail' && curBuy ? yoyPlan(buy.prev, buy.sum, curBuy, yearEnded ? null : (today || null)) : null;
  const yoy = yplan && buy && buy !== 'fail' && curBuy ? yoyTotal(yplan, buy.prev, curBuy, buy.cut) : null;
  if (yoy) { figures.prev_total = yoy.prev; figures.cmp_total = yoy.cur; }
  const st = reportState(yearEnded, meta?.closes, figures);
  const nowTag = yearEnded ? '' : '(현재 기준)';
  // 연간 재고·사용량(2026-12-13 검증 뒤): 연간 사용량 = 사용 기록에서 바로 센 합(/year-use, 못 받으면 월말 보고 합) — 월별 합계와 다르면 '확인 필요'.
  // 하루 평균 = 연간 사용량 ÷ 처음 쓴 달부터 마지막 집계 달까지의 영업일(안 쓴 달 포함, 월 평균을 다시 평균내지 않음)
  const names = new Map<number, { name: string; unit: string }>();
  for (const x of live) for (const u of x.r!.usage) if (!names.has(u.id)) names.set(u.id, { name: u.name, unit: u.stock_unit });
  for (const u of use || []) if (!names.has(u.id) && u.name && (u.used || u.checks?.length)) names.set(u.id, { name: u.name, unit: u.stock_unit || '' }); // 지난 기록만 있는 품목도
  const loaded = rowsM.map(x => (x.r && !x.future ? x.r : null));
  const dayArr = loaded.map(r => (r ? r.open_days || 0 : null));
  const items = new Map([...names].map(([id, nm]) => { const rec = use?.find(q => q.id === id) || null;
    return [id, { ...nm, rec, ...yearItemUse(loaded.map(r => (r ? r.usage.find(u => u.id === id)?.used || 0 : null)), dayArr, rec) }] as const; }));
  // 모델링팩 연간 사용량은 사용 인원(명) 기준(2026-12-31 사용자 '남은 팩이 기준이 아니라 인원수') — kg 재고 흐름의 안내·확인 대상에서 뺌
  const byKg = [...items.values()].filter(it => !isModeling(it.name));
  const flagged = byKg.filter(it => it.mismatch || it.rec?.flags?.length || it.rec?.checks?.length);
  const estNote = byKg.some(it => it.rec?.est);
  const dashNote = byKg.some(it => it.rec && it.rec.used == null); // 산정 불가 품목이 있을 때만 '—' 뜻 한 줄 // 기초 재고를 0으로 둔 품목이 있을 때만 표 아래 공통 안내(사용자 지정 문구)
  const lastRep = [...live].reverse().find(x => x.r?.stock)?.r || null;
  // 업체별 연간 입고·결제
  const vendors = new Map<string, { name: string; method: string | null; amount: number; bal: number; why: string; done: number; due: number; refund: number; missing: number; leader: boolean }>();
  for (const x of live) for (const p of traded(x.r!.payments || [])) {
    const v = vendors.get(p.name) || { name: p.name, method: p.payment_method, amount: 0, bal: 0, why: '', done: 0, due: 0, refund: 0, missing: 0, leader: false };
    if (isLeader(p)) v.leader = true;
    v.refund += refundSum(p); v.amount += p.amount; if (p.bal_used) { v.bal += p.bal_used; v.why ||= balLabel(p); } v.missing += (p.lines || []).filter(l => l.invoice === 'missing').length;
    if (!isLeader(p)) { if (p.status === '결제 예정') v.due += p.amount; else if (p.status === '결제 완료' || p.status === '잔액 차감') v.done += p.amount; }
    vendors.set(p.name, v);
  }
  const vendorList = [...vendors.values()].sort((a, b) => b.amount - a.amount);
  const team = yearStaff(list || [], pf.map(p => p || null) as (PerfMonth | null)[]);
  const snap = st.last?.staff ? new Map(st.last.staff.map(x => [x.id, x.remain_leave])) : null;
  const tsum = (k: 'work_days' | 'hours' | 'managed' | 'designated' | 'leave_used') => { const v = team.filter(x => x[k] != null); return v.length ? Math.round(v.reduce((t, x) => t + Number(x[k]), 0) * 10) / 10 : null; };
  // 연말 미처리: 그 해 결제 예정(달마다 한 번) · 명세서 미등록 · 결제 시점 미정 + 안 끝난 직접 등록 업무(한 번씩)
  const auto: Check[] = [];
  for (const x of live) for (const c of monthChecks({ payments: x.r!.payments ? traded(x.r!.payments) : null, totalBuy: null, payTableTotal: null, perf: null, fails: [] })) auto.push({ ...c, text: `${mm(x.m)} · ${c.text}`, kind: c.kind === 'plan' && !yearEnded ? 'plan' : c.kind });
  for (const x of rowsM) if (x.tag === '조회 실패') auto.unshift({ cat: '조회', text: `${mm(x.m)} 자료를 불러오지 못했어요`, kind: 'fail' });
  for (const d of st.diffs) auto.push({ cat: '마감 후 변경', text: `${FIG_LABEL[d.key] || d.key} ${figText(d.key, d.before)} → ${figText(d.key, d.after)}`, kind: 'error' });
  const tk = tasksForYear(meta?.tasks, year);
  const blocking = auto.some(c => c.kind === 'fail');
  const need = auto.filter(c => c.kind === 'check').length;
  const [plan, setPlan] = useState<Record<string, string>>(meta?.plan || {});
  const PLAN = ['재고 및 발주 계획', '구입비 및 지출 관리 계획', '직원 근무 및 업무 운영 계획', '개선 필요 사항'];
  const close = async () => {
    if (need && !await askConfirm({ title: `확인 필요 ${need}건이 남아 있어요`, message: '이대로 연간 마감할까요?', kind: 'ask' })) return;
    onClose?.({ figures, basis: '성과표·예약표 + 팀장 근무 안 한 날 재고체크', staff: team.map(x => ({ id: x.id, name: x.name, remain_leave: x.remain_leave })) });
  };
  const ny = Number(year) + 1;
  let n = 0;
  const stName = st.state === '중간 집계' ? '연간 중간 집계' : st.state;
  const unitV = (v: React.ReactNode, u: string) => <>{v}<small className="rp-unit">{u}</small></>;
  // 2026-12-15 사용자 시안 PDF '연말보고 디자인개선': 머리(제목 + 오른쪽 상태 상자 + 집계 기간·조회 기준 한 줄 + 아래 선, PDF는 장마다 되풀이),
  // 예약표는 가로 한 줄 카드(③, 새 장), 입고·결제(⑥)부터 새 장, 운영 계획은 이름 | 내용 상자
  return <article className="iv-paper rp-year">
    <header className="rp-yhead"><div className="rp-yhead-t"><h2>{year}년 피부팀 연말 보고</h2><span className={`rp-state rp-ybadge ${stateCls(stName)}`}>{stName}</span></div>
      <StateLine noState state={stName} period={`1/1 ~ ${yearEnded ? '12/31' : today ? md(today) : '12/31'}`} at={at} last={st.last} /></header>
    <Block n={++n} title="연간 결산 요약">
      <div className="rp-sum">
        <SumRow cls="r1 c3" cells={[['연간 총 구매금액', unitV(n0(figures.total_buy || 0), '원')], ['피부관리 인원', mg == null ? '확인 불가' : unitV(mg.toLocaleString('ko-KR'), '명')], ['입고 건수', unitV(figures.in_count, '건')]]} />
      </div>
      <YoyBuy year={Number(year)} buy={buy} plan={yplan} total={yoy} />
      {st.diffs.length ? <ul className="rp-diffs">{st.diffs.map(d => <li key={d.key}>마감 후 변경 · {FIG_LABEL[d.key] || d.key} {figText(d.key, d.before)} → {figText(d.key, d.after)}</li>)}</ul> : null}
    </Block>
    <div className="rp-split">
    <Block n={++n} title="월별 운영 비교" sub="단위: 원">
      <div className="iv-scroll"><table className="sf-table iv-year rp-months rp-tight"><thead><tr><th>월</th><th className="num">일반 구매</th><th className="num">선결제 구매</th><th className="num">총 구매금액</th></tr></thead>
        <tbody>{rowsM.map((x, i) => <tr key={x.m} className={[x.mid ? 'rp-mid' : '', i % 3 === 2 && i < 11 ? 'rp-qend' : ''].filter(Boolean).join(' ') || undefined}><td><b>{mm(x.m)}</b>{x.tag && x.tag !== '기록 없음' && x.tag !== '아직' && x.tag !== '조회 실패' && <small className="rp-mtag">{x.tag}</small>}</td>
          {x.future || !x.r || (x.tag === '기록 없음') ? <td className="num" colSpan={3}><small className="iv-muted">{x.tag}</small></td> : <>
            <td className="num">{n0(x.r.spend_general)}</td><td className="num">{x.r.spend_prepaid ? n0(x.r.spend_prepaid) : '—'}</td><td className="num"><b>{n0(x.r.spend_total)}</b></td></>}</tr>)}
          <tr className="iv-total-row"><td>합계</td>
            <td className="num">{n0(figures.general || 0)}</td><td className="num">{n0(figures.prepaid || 0)}</td><td className="num">{n0(figures.total_buy || 0)}</td></tr>
          </tbody></table></div>
    </Block>
    <Block title="업체별 연간 구매 비중"><VendorShare list={vendorList} total={figures.total_buy || 0} /></Block>
    </div>
    <Block n={++n} cls="rp-newpage" title="직원별 연간 근태·관리 실적" sub={snap ? '잔여연차는 마감 당시' : `잔여연차는 현재 기준(${today ? md(today) : '오늘'} 조회)`}>
      {/* 2026-12-15 사용자 '가로 한 줄에 다 넣으면 복잡': 한 칸 안에서 근태 현황 | 관리 실적 좌우 두 표, 시간당 관리 수·사용연차 뺌.
          일평균 = 관리 수 ÷ 관리 수가 집계된 날, 지정률 = 지정 환자 수를 적은 날의 지정 ÷ 그날 관리 수 × 100(안 적은 날은 분모에서도 뺌) */}
      {!team.length ? <p className="sf-hint">기록 없음</p> : <div className="iv-duo rp-staff2">
        <div><h4 className="rp-sub">근태 현황</h4><div className="iv-scroll"><table className="sf-table iv-year rp-tight"><thead><tr><th>직원</th><th className="num">근무일수<small>일</small></th><th className="num">실근무시간<small>시간</small></th><th className="num">토요일 휴무<small>일</small></th><th className="num">잔여연차<small>일</small></th></tr></thead>
          <tbody>{team.map(x => { const rl = snap ? snap.get(x.id) : x.remain_leave; return <tr key={x.id}><td><b>{x.name}</b></td><td className="num">{x.work_days ? cm(x.work_days) : '—'}</td><td className="num">{cm(x.hours)}</td><td className="num">{x.sat_off ? cm(x.sat_off) : '—'}</td><td className="num"><b>{cm(rl)}</b></td></tr>; })}
            <tr className="iv-total-row"><td>합계</td><td className="num">{tsum('work_days') ? cm(tsum('work_days')) : '—'}</td><td className="num">{cm(tsum('hours'))}</td><td className="num">{team.reduce((t, x) => t + x.sat_off, 0) ? cm(team.reduce((t, x) => t + x.sat_off, 0)) : '—'}</td><td className="num">—</td></tr></tbody></table></div></div>
        <div><h4 className="rp-sub">관리 실적</h4><div className="iv-scroll"><table className="sf-table iv-year rp-tight"><thead><tr><th>직원</th><th className="num">총 관리 수<small>명</small></th><th className="num">일평균<small>명</small></th><th className="num">지정 환자<small>명</small></th><th className="num">지정률<small>%</small></th></tr></thead>
          <tbody>{team.map(x => <tr key={x.id}><td><b>{x.name}</b></td><td className="num">{cm(x.managed)}</td><td className="num">{perDayOf(x.managed, x.mg_days)}</td><td className="num">{cm(x.designated)}</td><td className="num">{rateOf(x.designated, x.rate_mg)}</td></tr>)}
            {(() => { const mgs = team.reduce((t, x) => t + x.mg_days, 0); return <tr className="iv-total-row"><td>합계·평균</td><td className="num">{cm(tsum('managed'))}</td><td className="num">{perDayOf(tsum('managed'), mgs)}</td><td className="num">{cm(tsum('designated'))}</td><td className="num">{rateOf(tsum('designated'), team.reduce((t, x) => t + x.rate_mg, 0))}</td></tr>; })()}</tbody></table></div></div>
      </div>}
    </Block>
    <Block n={++n} title="연간 재고·사용량" sub={lastRep ? (lastRep.as_of && yearEnded ? `원내·업체 보관 ${md(lastRep.as_of)} 기준` : `원내·업체 보관 현재 기준${lastRep.count_date ? ` · 재고조사 ${md(lastRep.count_date)}` : ''}`) : undefined}>
      {/* 단위는 품목 이름 옆에 한 번만(2026-12-13 사용자 '반복 표기 정리') */}
      {!items.size ? <p className="sf-hint">기록 없음</p> : <div className="iv-scroll"><table className="sf-table rp-tight"><thead><tr><th>품목</th><th className="num">연간 사용량</th><th className="num">하루 평균</th><th className="num">원내</th><th className="num">업체 보관</th></tr></thead>
        <tbody>{[...items.entries()].map(([id, it]) => { const s = lastRep?.stock?.find(q => q.id === id), k = lastRep?.prepaid?.find(q => q.id === id);
          return <tr key={id}><td>{it.name} <small>{it.unit}</small></td>{isModeling(it.name) ? <><td className="num">{it.rec?.people != null ? `${cm(it.rec.people)}명` : '—'}</td><td className="num">{peopleText(it.rec?.people, it.days)}</td></>
            : <><td className="num">{qtyText(it.used, it.unit)}{it.rec?.partial ? <small className="rp-since">{md(it.rec.partial)}부터</small> : null}</td><td className="num">{perDayText(it.raw, it.unit)}</td></>}<td className="num">{s ? qtyText(s.hospital_stock, it.unit) : <small>기록 없음</small>}</td><td className="num">{k ? qtyText(k.vendor_stock, it.unit) : <small>해당 없음</small>}</td></tr>; })}</tbody></table></div>}
      {/* 2026-12-13 사용자: 상세 검증은 본문에 기본으로 안 보임 — 확인할 품목이 있을 때만 표 아래 '집계 확인 필요 N품목' 한 줄, 누르면 펼침, 인쇄·PDF에는 없음 */}
      {estNote ? <p className="rp-note">사용량은 거래명세서 및 재고 기록을 기준으로 산출하였으며, 미확인 기초 재고는 0으로 적용하였습니다.</p> : null}
      {dashNote ? <p className="rp-note">‘—’는 사용량을 산정할 수 없는 품목입니다.</p> : null}
      {use && flagged.length ? <details className="rp-fold rp-fold-keep rp-usefold iv-noprint"><summary>집계 확인 필요 {flagged.length}품목</summary><div><UseCheck items={[...items.values()]} rowsM={rowsM} ex={useEx || null} /></div></details> : null}
    </Block>
    <Block n={++n} cls="rp-newpage" title="연간 입고·결제 내역" sub={vendorList.length ? `거래 업체 ${vendorList.length}곳 · 단위: 원` : undefined}>
      {!vendorList.length ? <p className="sf-hint">기록 없음</p> : <div className="iv-scroll"><table className="sf-table iv-year rp-tight"><thead><tr><th>업체</th><th>결제 방법</th><th className="num">구매금액</th><th className="num">결제 완료</th><th className="num">{`결제 예정${nowTag}`}</th><th className="num">환급 입금</th></tr></thead>
        <tbody>{vendorList.map(v => <tr key={v.name}><td><b>{v.name}</b>{v.leader && <span className="iv-pstate is-leader iv-inline-tag">팀장 결제</span>}</td><td>{v.method || '—'}</td><td className={`num${v.leader ? ' iv-leader-amt' : ''}`}>{v.bal ? <span className="iv-balcalc"><small>구매 금액 {n0(v.amount + v.bal)}</small><small>{v.why} −{n0(v.bal)}</small><b className="iv-pamt">{n0(v.amount)}</b></span> : <b>{n0(v.amount)}</b>}</td><td className="num">{v.done ? n0(v.done) : v.bal ? <small>업체 잔액으로 결제</small> : '—'}</td><td className={`num${v.due ? ' is-due' : ''}`}>{v.due ? n0(v.due) : '—'}</td><td className="num">{v.refund ? n0(v.refund) : '—'}</td></tr>)}
          <tr className="iv-total-row"><td>합계</td><td /><td className="num">{n0(vendorList.reduce((t, v) => t + (v.leader ? 0 : v.amount), 0))}</td><td className="num">{n0(vendorList.reduce((t, v) => t + v.done, 0))}</td><td className="num">{n0(vendorList.reduce((t, v) => t + v.due, 0))}</td><td className="num">{n0(vendorList.reduce((t, v) => t + v.refund, 0))}</td></tr></tbody></table></div>}
      {live.some(x => x.r?.payments?.length) && <Fold keep label="월별·업체별 상세 거래 보기">{live.filter(x => x.r?.payments && traded(x.r.payments).length).map(x => <div key={x.m} className="rp-month-detail"><h4 className="iv-paysub">{mm(x.m)}</h4><PayTable list={traded(x.r!.payments!)} month={x.m} /></div>)}</Fold>}
    </Block>
    <Block n={++n} title={`${ny}년 운영 계획`}>
      <div className="rp-plan">{PLAN.map(t => <label key={t}><b>{t}</b>{onPlan ? <textarea className="iv-noprint-edit" value={plan[t] || ''} placeholder="미작성" onChange={e => setPlan({ ...plan, [t]: e.target.value })} onBlur={() => (plan[t] || '') !== (meta?.plan?.[t] || '') && onPlan({ ...(meta?.plan || {}), ...plan })} /> : null}
        <span className="rp-plan-print">{plan[t] || '미작성'}</span></label>)}
        <div><b>다음 해 이월 업무</b><span>{tk.open.length ? tk.open.map(t => t.text).join(' · ') : '없음'}</span></div></div>
    </Block>
    {onClose && yearEnded && st.state !== '마감 완료' && <div className="rp-close iv-noprint"><span>{blocking ? '확인 불가 자료를 먼저 정리해야 마감할 수 있어요' : st.state === '재확인 필요' ? '마감 뒤 숫자가 바뀌었어요' : ''}</span>
      <button type="button" className="sf-btn is-primary" disabled={blocking || !meta} onClick={close}>{st.state === '재확인 필요' ? '다시 마감' : '연간 마감 완료로 저장'}</button></div>}
    <p className="iv-foot">출력 {new Date().toLocaleString('ko-KR')} · 집계 기준일 {yearEnded ? '12/31' : today ? md(today) : '—'} · {st.state === '중간 집계' ? '연간 중간 집계' : st.state}</p>
  </article>;
}
