// 재고 API(/api/inventory/*)와 화면 공용 상태
import { useCallback, useEffect, useState } from 'react';

export type InvOption = { id: number; item_id: number; label: string | null; qty: number; bonus_qty: number; amount: number | null; prepaid: number; unit_label?: string | null; start_date?: string | null; end_date?: string | null };
export type InvItem = {
  id: number; name: string; vendor_id: number | null; vendor_name?: string | null; category: string | null; stock_unit: string; order_unit: string | null; pack_qty: number | null;
  price: number | null; min_stock: number; hospital_stock: number; vendor_stock: number; daily_mode: 'usage' | 'usage_only' | 'count' | null; prepaid: number; is_pack: number; memo: string | null; options: InvOption[]; unit_cost?: number | null; paid_unit_cost?: number | null; last_order?: { date: string; qty: number } | null;
};
export type InvVendor = { id: number; name: string; company: string | null; category: string | null; manager: string | null; payment_method: string | null; contact: string | null; bank: string | null; account: string | null; holder: string | null; memo: string | null; pay_timing?: 'order' | 'month' | 'leader' | null; active?: number; balance?: number };
export type InvOrder = { id: number; item_id: number; item_name: string; stock_unit: string; option_label: string | null; ordered_at: string; qty: number; bonus_qty: number; amount: number | null; prepaid: number; status: string; memo: string | null; received_qty?: number; contract_qty?: number | null; contract_amount?: number | null };
export type InvTx = { id: number; date: string; kind: 'in' | 'out' | 'prepaid_buy' | 'prepaid_in' | 'adjust'; item_id: number; item_name: string; stock_unit: string; vendor_id?: number | null; vendor_name: string | null; qty: number; bonus_qty: number; amount: number | null; hospital_delta: number; vendor_delta: number; hospital_after: number; stock_asof?: number | null; vendor_after: number | null; invoice: number; memo: string | null; daily_date: string | null; source?: string | null; invoice_ids?: string | null; updated_at?: number | null; updated_by?: string | null; cancelled_at?: number | null; cancel_reason?: string | null; vendor_asof?: number | null; item_prepaid?: number; sources?: KeepSource[] };
// 업체 보관에서 가져온 줄이 어느 결제에서 왔는지(먼저 결제한 것부터): prepaid = 선결제분, paid = 결제분, fix = 잔량 고침, old = 이전 잔량
export type KeepSource = { date: string | null; kind: 'prepaid' | 'paid' | 'fix' | 'old'; qty: number; tx: number | null; invoice_ids: string | null };
export type InvState = { today: string; imported: string | null; vendors: InvVendor[]; items: InvItem[]; orders: InvOrder[] };

export class InvError extends Error { detail = ''; unavailable = false; }
async function parse(res: Response) {
  const text = await res.text().catch(() => '');
  let data: any = {}; try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  // 2026-11-30 보고서 '불러오지 못했어요'만 떠서 원인을 알 수 없던 것 → 서버가 JSON이 아닌 글(서버 오류·한도 초과 등)을 주면 상태 번호와 앞부분을 같이 보여 줌
  const why = !data?.error && text ? ` (${res.status} · ${text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)})` : (!data?.error ? ` (${res.status})` : '');
  if (!res.ok) { const e = new InvError((data?.error || '재고 자료를 불러오지 못했어요.') + why); e.detail = data?.detail || ''; e.unavailable = !!data?.unavailable; throw e; }
  return data;
}
export const invGet = async (path: string, params: Record<string, string | number | undefined> = {}) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString();
  return parse(await fetch(`/api/inventory${path}${q ? `?${q}` : ''}`, { cache: 'no-store' }));
};
// 저장 한 번 = 고유 번호 하나(x-req-id). 같은 저장이 겹치면 하나만 보내고, 응답을 못 받으면 같은 번호로 한 번 더 물어 두 번 반영되지 않게 한다.
const inflight = new Map<string, Promise<any>>();
const newReqId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
export const invSend = (method: 'POST' | 'DELETE' | 'PATCH', path: string, body?: unknown) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const key = `${method} ${path} ${payload || ''}`;
  const busy = inflight.get(key);
  if (busy) return busy;
  const id = newReqId();
  const send = () => fetch(`/api/inventory${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-req-id': id }, body: payload });
  const p = (async () => { let res: Response; try { res = await send(); } catch { res = await send(); } return parse(res); })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
};

// 거래명세서 사진 올리기(여러 기록에 한 장)
// group: 같은 날·같은 업체에서 아직 사진 없는 입고 기록에도 함께 건다(입고확정과 함께 올릴 때)
export const invUploadInvoice = async (file: File, txIds: number[], group = false) => {
  const fd = new FormData(); fd.append('file', file); fd.append('tx_ids', txIds.join(',')); if (group) fd.append('group', '1');
  return parse(await fetch('/api/inventory/invoices', { method: 'POST', body: fd }));
};
export const invoiceSrc = (id: number | string) => `/api/inventory/invoices/${id}/file`;

// 여러 화면이 같은 재고 상태를 보도록 저장 후 알림
const listeners = new Set<() => void>();
export const announceInventory = () => listeners.forEach(fn => fn());
// 예전 일일재고 사진 숫자 넣기(서버가 요청마다 하루씩)를 화면을 열 때 끝까지 마저 한다 — 중간 상태가 보이지 않게 끝난 뒤 다시 불러옴
let fixing: Promise<void> | null = null;
export const finishOldFix = () => (fixing ??= (async () => {
  let worked = false;
  for (let i = 0; i < 12; i++) {
    const r = await invGet('/fix-left').catch(() => ({ left: 0 }));
    if (!r.left) break;
    worked = true;
  }
  if (worked) announceInventory();
})());
export const subscribeInventory = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function useInventory() {
  const [state, setState] = useState<InvState | null>(null);
  const [error, setError] = useState<InvError | null>(null);
  const load = useCallback(async () => {
    try { setState(await invGet('/state')); setError(null); }
    catch (e) { setError(e instanceof InvError ? e : new InvError('재고 자료를 불러오지 못했어요.')); }
  }, []);
  useEffect(() => { void load(); void finishOldFix(); listeners.add(load); return () => { listeners.delete(load); }; }, [load]);
  return { state, error, reload: load };
}

export const fmtQty = (v: number | null | undefined) => (v == null ? '—' : Number.isInteger(v) ? v.toLocaleString('ko-KR') : (Math.round(v * 100) / 100).toLocaleString('ko-KR'));
export const fmtWon = (v: number | null | undefined) => (v == null ? '단가 미확인' : `${Math.round(v).toLocaleString('ko-KR')}원`);
export const KIND_LABEL: Record<string, string> = { in: '입고', out: '출고', prepaid_buy: '선결제 구매', prepaid_in: '업체 보관에서 입고', adjust: '재고 맞추기' };
export const todayLocal = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; };
export const shiftMonth = (month: string, by: number) => { const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
export const unitHint = (it: InvItem) => (it.order_unit && it.pack_qty && it.order_unit !== it.stock_unit ? `1 ${it.order_unit} = ${fmtQty(it.pack_qty)} ${it.stock_unit}` : '');
// 옵션 기간(행사): 비우면 늘. 오늘이 기간 안이어야 주문 화면에 뜬다
export const optOpen = (o: InvOption, date: string) => (!o.start_date || o.start_date <= date) && (!o.end_date || date <= o.end_date);
export const optState = (o: InvOption, date: string): 'always' | 'on' | 'soon' | 'ended' => (!o.start_date && !o.end_date ? 'always' : o.end_date && date > o.end_date ? 'ended' : o.start_date && date < o.start_date ? 'soon' : 'on');
export const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
// 결제 시점: 카드·온라인결제는 늘 주문 시, 그 밖은 업체마다 저장한 값(없으면 미정)
export const timingOf = (v: InvVendor | null | undefined): 'order' | 'month' | null => (v?.pay_timing === 'order' || v?.pay_timing === 'month' ? v.pay_timing : /카드|온라인|홈페이지/.test(v?.payment_method || '') ? 'order' : null);
// 2026-11-20 사용자: '주문 시 결제' → '결제 시 배송'(결제해야 보내 주는 곳). 카드·온라인결제는 고르는 칸 없이 늘 결제 완료
export const TIMING_LABEL = { order: '결제 시 배송', month: '월말 결제' } as const;
export const autoPaid = (m?: string | null) => /카드|온라인|홈페이지/.test(m || '');
export const PAY_METHODS = ['카드결제', '온라인결제', '계좌입금', '방문결제'] as const;
export const UNITS = ['ea', '개', '봉', 'box', 'ml', 'sheet', 'l', 'set', 'kg', 'g']; // 개·봉: 2026-12-14 사용자
