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

// 연말 연간 사용량(2026-12-25 사용자 문서 '연말 집계 로직 최종 수정' — 월말 계산(flowUse)은 그대로, 연말만 이것):
// · 입고 = 실제 입고(병원재고 증가) + 지난 기록(거래명세서, 병원재고는 안 늘림 — 실제 거래일 기준, 같은 날·품목·수량의 실제 입고가 있으면 한 번만)
// · 그 해 전 재고 기록(재고 증감·재고조사)이 있으면 = 이월(carry): 기초 = 전년도 12/31 장부 재고(지금 재고 − 그 뒤 증감, 저장 안 함 → 몇 번 불러도 중복 이월 없음)
// · 기록이 없고 그 해 장부가 0에서 시작하면 = 새 품목(new): 기초 0(확인됨)
// · 기록이 없고 장부가 0에서 시작하지 않으면(예전 자료처럼 기초 기록 부족) = 첫 해(first): 기초 0 가정(est) —
//   첫 재고조사 이전 = 0 + 그날까지 입고 − 첫 조사 재고, 이후 = 첫 조사 재고 + 그 뒤 입고 − 기말 재고(조사 당일 입고·사용은 이전 쪽 한 곳)
// · 음수·조사 없음·분모 0 등은 0으로 바꾸지 않고 checks에 남김(화면은 '집계 확인 필요'만). 읽기만 — 기록·재고는 바꾸지 않음.
// 기초 재고 0 가정을 허락한 해(2026-12-25 사용자 문서 6·6-4: '2026년 예외 처리는 별도 설정, 이후 연도에는 자동 재사용하지 않음')
export const ZERO_OPENING_YEARS = new Set(['2026']);
export async function yearUse(db, from, to, all, { zeroYears = ZERO_OPENING_YEARS } = {}) {
  const allowZero = zeroYears.has(from.slice(0, 4));
  const items = await all(db, `SELECT id, name, stock_unit, hospital_stock FROM inv_items WHERE daily_mode IS NOT NULL AND (price IS NULL OR price <> 0)`);
  const txs = await all(db, `SELECT t.item_id, t.date, t.id, t.kind, t.hospital_delta, t.vendor_delta, t.daily_date, t.qty, t.bonus_qty, t.memo, t.cancelled_at FROM inv_tx t JOIN inv_items i ON i.id = t.item_id
    WHERE t.deleted_at IS NULL AND t.date >= ? AND i.daily_mode IS NOT NULL AND (i.price IS NULL OR i.price <> 0) ORDER BY t.item_id, t.date, t.id`, from);
  const prior = new Set((await all(db, `SELECT DISTINCT t.item_id FROM inv_tx t JOIN inv_items i ON i.id = t.item_id
    WHERE t.deleted_at IS NULL AND t.date < ? AND (t.hospital_delta <> 0 OR t.daily_date IS NOT NULL) AND i.daily_mode IS NOT NULL`, from)).map(r => r.item_id));
  // 2026-12-25 사용자 '가': 기초 0을 가정하는 해(첫 해)는 전년도 12월 입고(실제 입고 + 지난 기록, 취소 뺌)를 1/1 재고로 친다 — 12월에 쓴 양은 알 수 없음
  const y0 = String(+from.slice(0, 4) - 1);
  const decIn = new Map();
  if (allowZero) for (const r of await all(db, `SELECT t.item_id, sum(CASE WHEN t.hospital_delta <> 0 THEN t.hospital_delta ELSE coalesce(t.qty, 0) + coalesce(t.bonus_qty, 0) END) AS q FROM inv_tx t
    WHERE t.deleted_at IS NULL AND t.cancelled_at IS NULL AND t.kind IN ('in', 'prepaid_in') AND coalesce(t.vendor_delta, 0) = 0 AND t.date BETWEEN ? AND ? GROUP BY t.item_id`, `${y0}-12-01`, `${y0}-12-31`))
    if (r.q > 0) decIn.set(r.item_id, r.q);
  const byItem = new Map(items.map(i => [i.id, []]));
  for (const t of txs) byItem.get(t.item_id)?.push(t);
  // 거래명세서 사진 연결(같은 명세서에 걸린 두 기록 = 같은 거래로 확인됨)
  const inv = new Map();
  for (const l of await all(db, `SELECT l.invoice_id, l.tx_id FROM inv_invoice_links l JOIN inv_tx t ON t.id = l.tx_id WHERE t.deleted_at IS NULL AND t.date BETWEEN ? AND ?`, from, to)) {
    if (!inv.has(l.tx_id)) inv.set(l.tx_id, new Set()); inv.get(l.tx_id).add(l.invoice_id);
  }
  const sameInvoice = (a, b) => { const x = inv.get(a), y = inv.get(b); return !!x && !!y && [...x].some(i => y.has(i)); };
  const out = new Map();
  for (const it of items) {
    const rows = byItem.get(it.id) || [];
    const after = d => rows.reduce((a, t) => (t.date > d ? a + (t.hospital_delta || 0) : a), 0);
    const stockEnd = d => it.hospital_stock - after(d);
    const inYear = rows.filter(t => t.date <= to);
    const closing = stockEnd(to);
    if (!inYear.length && Math.abs(closing) < 1e-9) continue;
    const checks = [];
    const real = inYear.filter(t => RECEIPT.has(t.kind) && !t.cancelled_at && Math.abs(t.hospital_delta || 0) > 1e-9);
    // 병원재고에 반영하지 않은 실제 입고(거래명세서 지난 기록 등): 입고 기록인데 병원재고·업체 보관 증감이 0, 취소 아님 — 수량 + 증정
    const past = [], merged = [];
    let unsure = false;
    for (const t of inYear) {
      if (t.kind !== 'in' || t.cancelled_at || Math.abs(t.hospital_delta || 0) > 1e-9 || Math.abs(t.vendor_delta || 0) > 1e-9) continue;
      const q = (t.qty || 0) + (t.bonus_qty || 0);
      if (!(q > 0)) continue;
      const twin = real.filter(r => r.date === t.date && Math.abs((r.hospital_delta || 0) - q) < 1e-9);
      if (twin.some(r => sameInvoice(r.id, t.id))) { merged.push({ date: t.date, qty: r3(q) }); continue; } // 같은 거래명세서로 확인됨 → 한 번만
      if (twin.length) { unsure = true; checks.push({ kind: 'dup_unsure', date: t.date, qty: r3(q) }); } // 날짜·수량만 같음 → 합치지도 빼지도 않고 확정 안 함
      past.push({ date: t.date, qty: q });
    }
    const rcpt = (pred) => real.filter(t => pred(t.date)).reduce((a, t) => a + t.hospital_delta, 0) + past.filter(p => pred(p.date)).reduce((a, p) => a + p.qty, 0);
    const realIn = real.reduce((a, t) => a + t.hospital_delta, 0), pastIn = past.reduce((a, p) => a + p.qty, 0), recv = realIn + pastIn;
    const plain = closing - inYear.reduce((a, t) => a + (t.hospital_delta || 0), 0); // 그 해 1/1 장부 재고(= 전년도 12/31)
    let mode = prior.has(it.id) ? 'carry' : Math.abs(plain) < 1e-9 ? 'new' : 'first';
    if (mode === 'carry' && plain < -1e-9) { // 전년도 기말 재고를 확정할 수 없음
      if (allowZero) mode = 'first';
      else { checks.push({ kind: 'opening_neg', qty: r3(plain) }); mode = 'none'; }
    }
    if (mode === 'first' && !allowZero) { checks.push({ kind: 'no_opening' }); mode = 'none'; } // 예외 해가 아니면 기초 0을 가정하지 않음
    let opening = mode === 'carry' ? plain : 0, used = null, est = false, partial = null, since = null, count = null, pre = null, post = null;
    if (mode === 'first') {
      const c = inYear.find(t => t.daily_date);
      if (!c) checks.push({ kind: 'no_count' });
      else {
        opening = decIn.get(it.id) || 0;
        since = c.date; count = stockEnd(since);
        if (count < -1e-9) checks.push({ kind: 'count_neg', date: since, qty: r3(count) });
        pre = opening + rcpt(d => d <= since) - count; post = count + rcpt(d => d > since) - closing;
        // 첫 조사 재고가 그 전 입고보다 많음(이월 재고·입고 누락·조정·단위 등 원인 불명) → 이전 사용량을 산정할 수 없어 연간도 '—', 0으로 바꾸거나 이후만으로 대신하지 않음
        // 2026-12-25 사용자 '작년에 사 둔 걸로 계속 썼을 것': 첫 조사 재고가 그 전 입고보다 많으면(작년 재고) 1/1 재고를 알 수 없으니
        // 첫 재고조사 날부터 센 사용량(그날 적은 사용량 포함 — 월말 flowUse와 같은 기준) — 앞의 '—' 대체, 화면에 'M/D부터'
        if (pre < -1e-9) { const dayUse = inYear.filter(t => t.date === since && t.kind === 'out').reduce((a, t) => a + (t.qty || 0), 0); used = post + dayUse; partial = since; }
        else { used = pre + post; est = true; } // 기초 0을 실제로 적용한 품목만 공통 안내 대상
      }
    } else if (mode !== 'none') used = opening + recv - closing;
    if (unsure) { used = null; est = false; }
    if (used != null && used < -1e-9) checks.push({ kind: 'used_neg', qty: r3(used) });
    const avail = opening + recv;
    let burn = null;
    if (used != null) { if (!(avail > 1e-9)) checks.push({ kind: 'burn_den' }); else { burn = Math.round((used / avail) * 1000) / 10; if (burn > 100) checks.push({ kind: 'burn_high', qty: burn }); } }
    const firstDate = [...inYear.map(t => t.date), ...past.map(p => p.date)].sort()[0] || null;
    out.set(it.id, { id: it.id, name: it.name, stock_unit: it.stock_unit, mode, est, opening: r3(opening), real_in: r3(realIn), past_in: r3(pastIn), in_qty: r3(recv),
      closing: r3(closing), since, count: count == null ? null : r3(count), pre: pre == null ? null : r3(pre), post: post == null ? null : r3(post), used: used == null ? null : r3(used), burn, partial,
      first_date: firstDate, merged, checks });
  }
  return out;
}
