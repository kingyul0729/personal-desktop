// 재고 사용량 = 기간 시작 재고 + 기간 입고 − 기간 끝 재고(2026-12-25 사용자 '모든 재고 계산을 그렇게 해줘' —
// 예전 '적은 사용량(출고 기록)만 더하기'는 사용량을 안 적은 날이 빠져 실제보다 적었음, 3종 시트팩 451장 ↔ 실제 약 1,000장).
// 재고는 지금 병원재고에서 그 날짜 뒤 기록 증감을 거꾸로 빼서 구함(입출고 내역 병원재고 칸과 같은 기준), 입고 = 입고·업체 보관에서 입고의 병원재고 증가.
// 예전 앱 자료처럼 기간 시작 재고가 0보다 적게 나오면(그 전 기록이 없어 장부가 맞지 않음) 기간 안 첫 일일재고 실사 날부터 셈(since = 그 날, 그날 적은 사용량 포함).
// 읽기만 — 기록·재고는 바꾸지 않음.
const r3 = v => Math.round(v * 1000) / 1000;
const RECEIPT = new Set(['in', 'prepaid_in']);

/** 품목별 사용량. periods = [{key, from, to}] (같은 품목 목록에 기간 여럿) → Map(key → Map(item_id → {used, opening, receipts, closing, since}) */
export async function flowUse(db, periods, all) {
  if (!periods.length) return new Map();
  const start = periods.reduce((a, p) => (p.from < a ? p.from : a), periods[0].from);
  const items = await all(db, `SELECT id, hospital_stock FROM inv_items WHERE daily_mode IS NOT NULL AND (price IS NULL OR price <> 0)`);
  const txs = await all(db, `SELECT t.item_id, t.date, t.id, t.kind, t.hospital_delta, t.daily_date, t.qty FROM inv_tx t JOIN inv_items i ON i.id = t.item_id
    WHERE t.deleted_at IS NULL AND t.date >= ? AND i.daily_mode IS NOT NULL AND (i.price IS NULL OR i.price <> 0) ORDER BY t.item_id, t.date, t.id`, start);
  const byItem = new Map(items.map(i => [i.id, []]));
  for (const t of txs) byItem.get(t.item_id)?.push(t);
  const out = new Map();
  for (const p of periods) {
    const m = new Map();
    for (const it of items) {
      const rows = byItem.get(it.id) || [];
      const after = d => rows.reduce((a, t) => (t.date > d ? a + (t.hospital_delta || 0) : a), 0);
      const stockEnd = d => it.hospital_stock - after(d); // d날 끝 재고
      const inPer = rows.filter(t => t.date >= p.from && t.date <= p.to);
      if (!inPer.length && Math.abs(stockEnd(p.to)) < 1e-9) continue; // 기록도 재고도 없는 품목은 줄을 안 만듦
      const closing = stockEnd(p.to);
      let opening = closing - inPer.reduce((a, t) => a + (t.hospital_delta || 0), 0), since = null, from = p.from, extra = 0;
      if (opening < -1e-9) {
        const s = inPer.find(t => t.daily_date && stockEnd(t.date) >= -1e-9)?.date;
        if (!s) { m.set(it.id, { used: null, opening: null, receipts: null, closing: r3(closing), since: null }); continue; }
        since = s; opening = stockEnd(s);
        extra = inPer.filter(t => t.date === s && t.kind === 'out').reduce((a, t) => a + (t.qty || 0), 0); // 그날 적은 사용량
        from = s;
      }
      const receipts = inPer.filter(t => RECEIPT.has(t.kind) && (since ? t.date > from : true)).reduce((a, t) => a + (t.hospital_delta || 0), 0);
      m.set(it.id, { used: r3(opening + receipts - closing + extra), opening: r3(opening), receipts: r3(receipts), closing: r3(closing), since });
    }
    out.set(p.key, m);
  }
  return out;
}
