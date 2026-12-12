// 연말 ⑤ 연간 재고·사용량 검증(2026-12-13 사용자 '품목별 월간 사용량과 연간 합산을 비교해 집계 기간·누락·중복·단위 환산 오류 확인, 원본은 고치지 않고'):
// 그 해 사용 기록(출고)을 한 줄씩 읽어 품목마다 달별 합계와 의심 줄만 돌려준다 — 읽기만, 기록을 바꾸지 않음.
//  · 중복 의심: 일일재고 사용(daily_date)이 같은 품목·같은 마감일에 두 줄 이상 / 일반 출고가 같은 품목·날짜·수량·메모로 두 줄 이상
//  · 단위 확인: 수량과 재고 증감이 다른 줄(출고는 늘 재고 단위로 qty = −증감) / 그 품목 사용 기록 중앙값의 10배를 넘는 한 줄(5줄 이상 있을 때만)
//  · 기간 확인: 일일재고 사용의 기록 날짜와 마감일이 다른 줄(다른 달로 잡힐 수 있음)
const r3 = v => Math.round(v * 1000) / 1000;

export function useCheck(rows) {
  const byItem = new Map();
  for (const t of rows) {
    const it = byItem.get(t.item_id) || { months: Array(12).fill(0), rows: [] };
    const m = Number(String(t.date).slice(5, 7)) - 1;
    if (m >= 0 && m < 12) it.months[m] = r3(it.months[m] + (Number(t.qty) || 0));
    it.rows.push(t);
    byItem.set(t.item_id, it);
  }
  const out = new Map();
  for (const [id, it] of byItem) {
    const flags = [];
    const group = new Map();
    for (const t of it.rows) {
      const key = t.daily_date ? `d|${t.daily_date}` : `o|${t.date}|${r3(t.qty)}|${t.memo || ''}`;
      group.set(key, [...(group.get(key) || []), t]);
    }
    for (const [key, g] of group) if (g.length > 1) flags.push({ kind: 'dup', date: g[0].daily_date || g[0].date, qty: r3(g.reduce((a, t) => a + (Number(t.qty) || 0), 0)), n: g.length, daily: key.startsWith('d|') });
    const qs = it.rows.map(t => Number(t.qty) || 0).filter(q => q > 0).sort((a, b) => a - b);
    const med = qs.length >= 5 ? qs[Math.floor(qs.length / 2)] : null;
    for (const t of it.rows) {
      const q = Number(t.qty) || 0;
      if (Math.abs(q + (Number(t.hospital_delta) || 0)) > 0.001) flags.push({ kind: 'unit', date: t.date, qty: r3(q), delta: r3(Number(t.hospital_delta) || 0) });
      else if (med != null && q > med * 10) flags.push({ kind: 'odd', date: t.date, qty: r3(q), median: r3(med) });
      if (t.daily_date && t.daily_date !== t.date) flags.push({ kind: 'period', date: t.date, daily_date: t.daily_date, qty: r3(q) });
    }
    flags.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    out.set(id, { months: it.months, rows: it.rows.length, flags });
  }
  return out;
}
