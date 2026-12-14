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
// grid = 그 그림을 64×90 회색 칸으로 줄인 값(base64, 5760바이트) — 앱 가격표 이름이 달라도 그림 자체로 짝을 찾음(2026-12-09 사용자 화면 '맞는 가격표 없음')
export type SpotSheet = { folder: string; name: string; spots: PriceSpot[]; grid?: string };
export const GRID_W = 64, GRID_H = 90;
const unb64 = (g: string) => Uint8Array.from(atob(g), c => c.charCodeAt(0));
// 두 그림 칸 값 중 밝기가 40 넘게 다른 칸 수(같은 그림 ≈ 0, 숫자·원장님 표만 다른 리프팅 가격표끼리도 5칸 넘게 다름)
export function gridDiff(a: string, b: string): number {
  const x = unb64(a), y = unb64(b);
  if (x.length !== y.length || x.length !== GRID_W * GRID_H) return Infinity;
  let n = 0; for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > 40) n++;
  return n;
}
// 그림으로 짝: 가장 가까운 장이 3칸 이하로 다르고, 다음으로 가까운 장보다 3칸 넘게 가까울 때만
export function gridMatch(sheets: SpotSheet[], grid: string): SpotSheet | undefined {
  const ds = sheets.filter(s => s.grid).map(s => ({ s, d: gridDiff(s.grid!, grid) })).sort((a, b) => a.d - b.d);
  if (!ds.length || ds[0].d > 3 || (ds[1] && ds[1].d - ds[0].d <= 3)) return undefined;
  return ds[0].s;
}
export function tierPrices(price: number) {
  return TIERS.map(t => { const rate = prepaidDiscountRates[Number(t) as PrepaidTier]; const won = Math.round(price * (1 - rate / 100)); return { t, won, save: price - won, rate }; });
}
const norm = (s: string) => s.replace(/\s+/g, '').replace(/0(\d)/g, '$1');
// 탭 이름 + 가격표 이름이 같은 그림의 가격 자리(띄어쓰기·'01'/'1' 무시) → 없으면 그림 칸 값(grid)으로 → 그래도 없으면
// 같은 탭 안에서 한쪽 이름 낱말이 다른 쪽에 모두 들어 있으면 같은 그림(원장님이 다르면 아님)
// 2026-12-15 사용자 '계산기 모양이 이미지에 맞게 안 들어가': 지금 보이는 그림의 칸 값을 알면, 칸 값이 있는 장은 그림이 같을 때만(가로·세로·예전 그림에 다른 그림 자리를 얹지 않음).
// 같은 가격표 이름으로 가로·세로 두 장을 올릴 수 있음(그림으로 갈림).
export const SAME_GRID = 6;
export function spotsFor(sheets: SpotSheet[], folder: string, name: string, grid?: string): PriceSpot[] {
  if (grid) sheets = sheets.filter(s => !s.grid || gridDiff(s.grid, grid) <= SAME_GRID);
  const same = sheets.filter(s => norm(s.folder) === norm(folder));
  const exact = same.find(s => norm(s.name) === norm(name));
  if (exact) return exact.spots;
  if (grid) { const g = gridMatch(sheets, grid); if (g) return g.spots; }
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
