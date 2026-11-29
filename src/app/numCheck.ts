// 숫자 점검(2026-11-29 사용자 시안 2 '다 맞으면 한 줄, 틀린 곳만 쉬운 말로', 월말보고서 맨 위 — 고치지 않고 보여 주기만).
// 서버 /fix-check(재고 기록 점검) + 보고 달의 결제 합계를 사람이 읽는 문장으로 바꾼다.
export type FixCheck = {
  daily?: { wrong: { date: string; item: string; photo: number; app: number }[] };
  after?: { item: string | null; status: string }[];
  ledger?: { item: string; hospital: number; vendor: number }[];
  cancel?: { date: string; item: string }[];
  dupPay?: { date: string; item: string; n: number }[];
};
type PayLike = { name: string; amount: number; status?: string };
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const n = (v: number) => Number(v).toLocaleString('ko-KR');

export function checkLines(chk: FixCheck | null, rep?: { spend_total: number; payments?: PayLike[] } | null): string[] {
  const out: string[] = [];
  if (chk) {
    for (const w of chk.daily?.wrong || []) out.push(`${md(w.date)} ${w.item} 마감재고가 예전 사진은 ${n(w.photo)}인데 앱은 ${n(w.app)}이에요`);
    for (const a of chk.after || []) if (a.status === 'skipped' && a.item) out.push(`${a.item} 예전 출고 사진에 맞추는 기록이 안 들어갔어요`);
    for (const l of chk.ledger || []) {
      if (l.hospital < 0) out.push(`${l.item} 병원재고가 0보다 적어요 (${n(l.hospital)})`);
      if (l.vendor < 0) out.push(`${l.item} 업체 보관 잔량이 0보다 적어요 (${n(l.vendor)})`);
    }
    for (const c of chk.cancel || []) out.push(`${md(c.date)} ${c.item} 취소한 입고가 재고에서 안 빠졌어요`);
    for (const d of chk.dupPay || []) out.push(`${md(d.date)} ${d.item} 같은 주문의 결제가 ${d.n}번 들어갔어요`);
  }
  if (rep?.payments) {
    const pays = rep.payments.filter(p => p.status !== '팀장 결제');
    const sum = pays.reduce((x, p) => x + (p.amount || 0), 0);
    if (Math.round(sum) !== Math.round(rep.spend_total || 0)) out.push(`이달 결제 합계와 지출 합계가 ${n(Math.abs(Math.round(sum - (rep.spend_total || 0))))}원 달라요`);
    for (const p of pays) if (p.status === '—' && p.amount > 0) out.push(`${p.name} 결제 시점이 안 정해져 결제 완료·결제 예정에 안 들어가요`);
  }
  return out;
}
