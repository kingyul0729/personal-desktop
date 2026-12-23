// 가격 점검(2026-12-24 사용자 '6번'): 같은 가격이 가격표 위치 자료(가격 누르면 뜨는 할인 창)와 프로그램 비교 자료에 따로 들어 있어,
// 한쪽만 고치면 상담 중 숫자가 어긋남 → 이름이 같은(띄어쓰기·'·'·'+'·괄호·'01'의 0 무시, 원장님은 따로) 둘을 견줘 금액이 다른 것만 목록으로. 읽기만 하고 고치지 않음.
import { docOf, type SpotSheet } from './priceTier.ts';

type Prog = { category: string; name: string; price: number | null };
export type PriceGap = { folder: string; label: string; doc: '' | 'main' | 'sub'; sheetPrice: number; programPrices: number[] };

export const gapKey = (s: string) => s
  .replace(/\(\s*(대표\s*원장님|부원장님)\s*\)/g, '')
  .toLowerCase()
  .replace(/(^|\D)0(\d)/g, '$1$2')
  .replace(/[\s·+/,()[\]]/g, '');

export function priceGaps(sheets: SpotSheet[], programs: Prog[]): { compared: number; gaps: PriceGap[] } {
  const byKey = new Map<string, number[]>();
  for (const p of programs) {
    if (p.price == null) continue;
    const k = `${gapKey(p.name)}|${docOf(p.name)}`;
    byKey.set(k, [...(byKey.get(k) || []), p.price]);
  }
  const seen = new Set<string>(); const gaps: PriceGap[] = []; let compared = 0;
  for (const sh of sheets) {
    if (/단가표/.test(sh.folder)) continue; // 1회 시술 단가표는 프로그램이 아님
    const doc = docOf(sh.name) as PriceGap['doc'];
    for (const sp of sh.spots || []) {
      if (sp.table || !sp.price) continue;
      const k = `${gapKey(sp.label)}|${doc}`;
      const once = `${k}|${sp.price}`;
      if (seen.has(once)) continue; // 가로·세로 그림의 같은 가격은 한 번만
      seen.add(once);
      const prices = byKey.get(k);
      if (!prices) continue;
      compared++;
      if (!prices.includes(sp.price)) gaps.push({ folder: sh.folder, label: sp.label, doc, sheetPrice: sp.price, programPrices: [...new Set(prices)] });
    }
  }
  return { compared, gaps };
}
