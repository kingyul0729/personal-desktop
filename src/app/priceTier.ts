// 선결제권 가격표 짝 찾기(2026-12-09 사용자 '모든 카테고리 공통 가격표 전환'):
// 숨은 탭 '선결제 300'·'선결제 400'·'선결제 500'의 그림 이름 = '탭 가격표 이름'(예 '색소 스페셜 토닝 01', '리프팅 올리지오 리프팅 (대표 원장님)').
// 정가 가격표와는 이름 낱말이 가장 많이 겹치는 것끼리 짝(원장님이 다르면 짝 아님, '01'과 '1'은 같게, 하나도 안 겹치면 없음).
import { prepaidDiscountRates, type PrepaidTier } from './prepaid.ts';
export const TIERS = ['300', '400', '500'] as const;
export type Tier = typeof TIERS[number];
type Named = { name: string };
const docOf = (s: string) => /부원장/.test(s) ? 'sub' : /대표/.test(s) ? 'main' : '';
// 원장님 이름과 탭 이름(예 '리프팅')은 낱말 수에 넣지 않음 — 원장님은 따로 맞춰 봄
const nameTokens = (s: string, cat: string) => s.split(/[\s·+&()\[\]•,]+/).filter(t => t && !/원장/.test(t) && t !== cat).map(t => t.replace(/^0(\d)/, '$1'));
const strip = (name: string, cat: string) => name.startsWith(`${cat} `) ? name.slice(cat.length + 1) : name;
export function tierMatch<T extends Named>(list: T[], cat: string, name: string): T | undefined {
  const want = nameTokens(strip(name, cat), cat), wd = docOf(name);
  let best: T | undefined, top = 0;
  for (const x of list) {
    const title = strip(x.name, cat), xd = docOf(title);
    if (wd && xd && wd !== xd) continue;
    const have = new Set(nameTokens(title, cat)), score = want.filter(t => have.has(t)).length;
    if (score > top) { top = score; best = x; }
  }
  return best;
}

// 선결제권 적용가 비교(2026-12-09 사용자): 정가 가격표의 가격 글자 상자(숫자 + '만원', 그림 비율) 전체가 터치 영역 → 300·400·500만원권 금액과 절감액.
// 할인은 선결제권과 같은 prepaidDiscountRates(정가에서 한 번, 원 단위 반올림 — 선결제 가격표 PDF 숫자와 같음).
// base = 이 가격이 더해지는 같은 그림의 가격 이름들(흉터 '양볼 시술 시 추가' 코 / 미간 등) — 비교는 그 가격 + 추가 금액으로
export type PriceSpot = { x0: number; y0: number; x1: number; y1: number; price: number; label: string; base?: string[] };
export type SpotSheet = { folder: string; name: string; spots: PriceSpot[] };
export function tierPrices(price: number) {
  return TIERS.map(t => { const rate = prepaidDiscountRates[Number(t) as PrepaidTier]; const won = Math.round(price * (1 - rate / 100)); return { t, won, save: price - won, rate }; });
}
const norm = (s: string) => s.replace(/\s+/g, '').replace(/0(\d)/g, '$1');
// 탭 이름 + 가격표 이름이 같은 그림의 가격 자리(띄어쓰기·'01'/'1' 무시)
// — 이름이 조금 달라도(앱에 올린 그림 이름) 같은 탭 안에서 한쪽 이름 낱말이 다른 쪽에 모두 들어 있으면 같은 그림(원장님이 다르면 아님)
export function spotsFor(sheets: SpotSheet[], folder: string, name: string): PriceSpot[] {
  const same = sheets.filter(s => norm(s.folder) === norm(folder));
  const exact = same.find(s => norm(s.name) === norm(name));
  if (exact) return exact.spots;
  const want = nameTokens(strip(name, folder), folder), wd = docOf(name);
  if (!want.length) return [];
  let best: SpotSheet | undefined, top = 0;
  for (const s of same) {
    const have = nameTokens(strip(s.name, folder), folder), sd = docOf(s.name);
    if (!have.length || (wd || sd) && wd !== sd) continue;
    const inter = want.filter(t => have.includes(t)).length;
    if ((inter === want.length || inter === have.length) && inter > top) { top = inter; best = s; }
  }
  return best?.spots ?? [];
}
