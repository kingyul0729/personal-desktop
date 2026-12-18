// 여드름 4주 ↔ 6주 전용 비교(2026-12-18 사용자 문서·그림 2장 '치료 구성 및 비용 비교 · 카프리 추가'):
// 등록된 '여드름 프로그램 4회'·'여드름 프로그램 6회'와 카프리를 더한 4회('… 4회 + 카프리 … (부분)'·'(전체)')만 쓴다 — 금액은 코드에 없음.
// 카프리 추가 금액 = 카프리를 더한 4회 등록 금액 − 4회 등록 금액(할인 아님, 원 단위), 최종 = 4회 금액 + 고른 추가 금액(매번 기본에서 다시).
// 회차·횟수는 등록 구성(items)의 횟수에서 셈: 회차 = 모든 줄 횟수 합(모든 회차 압출, 주 1회), 스케일링·진정·카프리 = 그 이름이 든 줄의 횟수 합.
export type AItem = { name: string; qty: number | null; label?: string };
export type AProgram = { id: string; name: string; price: number | null; items?: AItem[] };
export type AcneOpt = 'none' | 'part' | 'whole';

const plain = (n: number) => (p: AProgram) => new RegExp(`^여드름 프로그램\\s*${n}회$`).test(p.name.trim());
const sumBy = (items: AItem[] | undefined, re?: RegExp) => (items ?? []).reduce((s, i) => s + (typeof i.qty === 'number' && (!re || re.test(i.name)) ? i.qty : 0), 0);
export const acneCounts = (items?: AItem[]) => ({ visits: sumBy(items), scaling: sumBy(items, /스케일링/), calm: sumBy(items, /진정/), capri: sumBy(items, /카프리/) });

// 카프리를 더한 4회: 이름(없으면 구성 이름)에 '부분' 또는 '전체' 하나만 있어야 그 옵션
const kindOf = (p: AProgram): 'part' | 'whole' | null => {
  for (const t of [p.name, (p.items ?? []).map(i => i.name).join(' ')]) {
    const a = /부분/.test(t), b = /전체/.test(t);
    if (a !== b) return a ? 'part' : 'whole';
  }
  return null;
};
export type AcneSet = { a4: AProgram; a6: AProgram; adds: { opt: AcneOpt; won: number; label: string }[] };
export function acneSet(list: AProgram[]): AcneSet | null {
  const a4 = list.find(plain(4)), a6 = list.find(plain(6));
  if (!a4 || !a6 || a4.price == null || a6.price == null) return null;
  const adds: AcneSet['adds'] = [{ opt: 'none', won: 0, label: '추가 없음' }];
  for (const opt of ['part', 'whole'] as const) {
    const p = list.find(x => /^여드름 프로그램\s*4회\s*\+/.test(x.name.trim()) && /카프리/.test(x.name) && kindOf(x) === opt);
    if (!p || p.price == null || p.price < a4.price) continue;
    const n = acneCounts(p.items).capri;
    adds.push({ opt, won: p.price - a4.price, label: `${opt === 'part' ? '부분' : '전체'}${n ? ` ${n}회` : ''}` });
  }
  return { a4, a6, adds };
}
export const acneFinal = (set: AcneSet, opt: AcneOpt) => (set.a4.price ?? 0) + (set.adds.find(x => x.opt === opt)?.won ?? 0);
export const isAcne4 = (p?: AProgram) => !!p && plain(4)(p);
export const isAcne6 = (p?: AProgram) => !!p && plain(6)(p);
