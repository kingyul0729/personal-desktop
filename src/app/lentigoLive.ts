// 흑자 집중 치료 비교 그림 위 실시간 계산(2026-12-19 사용자 '치료 범위 및 비용 비교 화면 그대로, 좌측 흑자 개수 조절·자동 계산')
// 흑자마다 크기(등록된 크기별 1개당 금액)가 따로 있고, 정상가 = 흑자마다 금액 합, 할인은 그 합에 한 번(1개 0 · 2개 10% · 3개 20% · 4개 30%, 원 단위 반올림)
// 5개부터는 원장님 협의(금액 없음). 금액은 코드에 없음 — 등록된 흑자 크기별 프로그램 금액만 씀.
export const LIVE_RATES: Record<number, number> = { 1: 0, 2: 0.1, 3: 0.2, 4: 0.3 };
export const LIVE_MAX = 6;
export function liveCalc(prices: number[]) {
  const n = prices.length;
  const normal = prices.reduce((s, p) => s + p, 0);
  const rate = n in LIVE_RATES ? LIVE_RATES[n] : null;
  const final = rate == null ? null : normal - Math.round(normal * rate);
  return { n, normal, rate, final };
}
// 비용 차이 = 오른쪽 프로그램 금액 − 왼쪽 최종 금액
export function liveDiff(right: number, left: number | null): { kind: 'nego' | 'same' | 'right' | 'left'; won: number } {
  if (left == null) return { kind: 'nego', won: 0 };
  if (right === left) return { kind: 'same', won: 0 };
  return right > left ? { kind: 'right', won: right - left } : { kind: 'left', won: left - right };
}
// 흑자를 더할 때 새 흑자의 크기 = 지금 고른 크기, 줄일 때는 마지막에 더한 것부터
export const liveAdd = (sizes: number[], cur: number) => (sizes.length >= LIVE_MAX ? sizes : [...sizes, cur]);
export const liveRemove = (sizes: number[]) => (sizes.length <= 1 ? sizes : sizes.slice(0, -1));
// 흑자 하나를 누르면 다음 크기로(마지막 다음은 처음)
export const liveCycle = (sizes: number[], i: number, count: number) => sizes.map((s, k) => (k === i ? (s + 1) % Math.max(1, count) : s));
// 흑자 크기 및 개수 창(2026-12-19 사용자): 크기별 개수 ↔ 흑자 목록(작은 크기부터)
export const liveCounts = (sizes: number[], count: number) => Array.from({ length: count }, (_, k) => sizes.filter(s => s === k).length);
export const liveFromCounts = (counts: number[]) => counts.flatMap((c, k) => Array.from({ length: c }, () => k));
