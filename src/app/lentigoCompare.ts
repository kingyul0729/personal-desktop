// 흑자 제거 비교(2026-11-27 사용자): 색소 탭의 크기별 흑자 프로그램('흑자 제거 (1cm 이하)' 등, 1개당 금액)을
// 고르기 목록에서 '흑자 제거' 하나로 묶고, 크기별 개수를 정하면 등록된 1개당 금액 × 개수의 합이 총액.
// 레이저 회차는 등록된 구성 그대로(개수만큼 곱하지 않음). PICO 532 흑자 제거는 'PICO 532 · 흑자 제거' 한 줄로 비교 —
// 스페셜 토닝 03·04 '추가 관리'(얼굴 전체 CO₂ 또는 흑자 PICO 532)는 흑자 비교일 때 이 줄에 '얼굴 전체'로.
// 금액은 모두 등록된 price_programs 값만 쓴다(고정 금액 없음).
export type LItem = { name: string; qty: number | null; label?: string };
export type LProgram = { id: string; category: string; name: string; price: number | null; items: LItem[]; line?: string; desc?: string; fit?: string };
export type LSize = { id: string; size: string; price: number; items: LItem[]; desc?: string };

export const LENTIGO_ID = 'lentigo';
export const LENTIGO_NAME = '흑자 제거';
export const PICO_ROW = 'PICO 532'; // 흑자 제거 레이저 이름 하나로(2026-11-27 사용자) — 표에서는 이름 아래 작은 '흑자 제거'
const SIZE_RE = /^흑자 제거\s*\((.+)\)$/;
const isPico = (name: string) => /532/.test(name) && !/\+/.test(name);
// 흑자 프로그램의 PICO 532 회차(등록 구성 그대로, 표에서 '3개' 아래 작은 'N회')
export const picoQty = (sizes: LSize[]) => sizes[0]?.items.find(i => isPico(i.name))?.qty ?? null;

export const lentigoSizes = (list: LProgram[]): LSize[] => list
  .map(p => { const m = p.name.match(SIZE_RE); return m && p.price != null ? { id: p.id, size: m[1], price: p.price, items: p.items, desc: p.desc } : null; })
  .filter((x): x is LSize => !!x)
  .sort((x, y) => x.price - y.price);

export const lentigoCount = (counts: Record<string, number>) => Object.values(counts).reduce((s, n) => s + (n > 0 ? n : 0), 0);

// 개수별 할인(2026-11-27 사용자, 가격표 '여러 개 치료 시 추가 할인'): 크기와 관계없이 전체 개수로 — 1개 0 · 2개 10% · 3개 20% · 4개 이상 30%
// (2026-12-18 사용자 '4개 이상 30% 기본 할인 후 원장님 협의' — 예전엔 5개 이상 null '할인 기준 확인 필요'), 0개는 null
export const LENTIGO_RATES: Record<number, number> = { 1: 0, 2: 0.1, 3: 0.2, 4: 0.3 };
export const lentigoRate = (n: number): number | null => (n >= 4 ? LENTIGO_RATES[4] : n in LENTIGO_RATES ? LENTIGO_RATES[n] : null);
// 정상 총액 = Σ 등록 1개당 금액 × 개수, 할인은 정상 총액 전체에 한 번만(늘 원본 금액·지금 개수로 다시 계산)
export function lentigoTotal(sizes: LSize[], counts: Record<string, number>) {
  const n = lentigoCount(counts);
  const normal = sizes.reduce((s, z) => s + z.price * Math.max(0, counts[z.id] ?? 0), 0);
  const rate = lentigoRate(n);
  const off = rate == null ? null : Math.round(normal * rate);
  return { n, normal, rate, off, final: off == null ? null : normal - off };
}

// 크기별 개수 → 가상 프로그램(금액 = 할인 후 최종 금액, 5개 이상은 null; 구성은 가장 작은 크기 프로그램의 등록 구성)
export function lentigoProgram(sizes: LSize[], counts: Record<string, number>, category = '색소'): LProgram | null {
  if (!sizes.length) return null;
  const { n, final: price } = lentigoTotal(sizes, counts);
  const items = sizes[0].items.map(i => (isPico(i.name) ? { name: PICO_ROW, qty: null, label: `${n}개` } : i));
  if (!items.some(i => i.name === PICO_ROW)) items.unshift({ name: PICO_ROW, qty: null, label: `${n}개` });
  return { id: LENTIGO_ID, category, name: LENTIGO_NAME, price, items, desc: sizes[0].desc };
}

// '1cm 이하 · 33만원 × 3 + 1cm 초과 ~ 2cm 이하 · 44만원 × 1'용 줄
export const lentigoParts = (sizes: LSize[], counts: Record<string, number>) => sizes.filter(z => (counts[z.id] ?? 0) > 0).map(z => ({ size: z.size, price: z.price, n: counts[z.id] }));

// 흑자 비교일 때 상대 프로그램: 추가 관리 항목(이름에 '흑자'와 '532' — 가격표대로 '얼굴 전체 CO₂ / 흑자 제거 (PICO 532)' 택1,
// '흑자 제거 (PICO 532)' 포함, 2026-12-02)은 PICO 532 줄에 '얼굴 전체', 단독 PICO 532 항목도 같은 줄로
const isAddon = (n: string) => n === '추가 관리' || (/흑자/.test(n) && /532|PICO/.test(n));
export const withPicoRow = (p: LProgram): LProgram => ({
  ...p,
  items: p.items.map(i => (isAddon(i.name) ? { name: PICO_ROW, qty: null, label: '얼굴 전체' } : isPico(i.name) ? { ...i, name: PICO_ROW } : i)),
});

// 추가 금액이 들어간 상품은 등록된 최종 금액 그대로 — 카드 아래 '기본 N + 추가 M' 풀이만(같은 이름의 기본 프로그램이 있을 때)
// 기본형 ↔ '추가 관리(1개)' 짝: 흑자 비교에서 기본형에 'PICO 532 흑자 제거 추가'를 켜면 등록된 추가 관리(1개) 상품으로 바꿔 보여 줌(금액을 따로 더하지 않아 두 번 가산 없음)
export function addonPair(p: LProgram, list: LProgram[]): { base: LProgram; plus: LProgram } | null {
  const m = p.name.match(/^(.+?)\s+추가 관리/);
  const base = m ? list.find(x => x.name === m[1]) : p;
  const plus = base && list.find(x => x.name === `${base.name} 추가 관리(1개)`);
  return base && plus ? { base, plus } : null;
}
export function extraSplit(p: LProgram, list: LProgram[]): { base: number; extra: number } | null {
  const m = p.name.match(/^(.+?)\s+추가 관리/);
  const base = m ? list.find(x => x.name === m[1]) : undefined;
  return base?.price != null && p.price != null ? { base: base.price, extra: p.price - base.price } : null;
}

// 고르기 목록: 크기별 흑자 프로그램 자리에 '흑자 제거' 하나
export function withLentigo<T extends LProgram>(list: T[], virtual: T | null): T[] {
  if (!virtual) return list;
  const first = list.findIndex(p => SIZE_RE.test(p.name));
  const rest = list.filter(p => !SIZE_RE.test(p.name));
  const at = list.slice(0, first).filter(p => !SIZE_RE.test(p.name)).length;
  return [...rest.slice(0, at), virtual, ...rest.slice(at)];
}

// 흑자 집중 치료 ↔ 스페셜 토닝 3·4(+ 흑자 제거 · 얼굴 전체 CO₂ 제거) 전용 비교(2026-12-18 사용자 문서·그림 '치료 범위 및 비용 비교' → 같은 날 밤 문서 v2):
// 왼쪽 = 크기별 개수(1개당 금액은 등록된 크기별 흑자 프로그램), 정상 = Σ 1개당 × 개수, 할인은 정상 합에 한 번 —
// 기본은 개수별 자동(lentigoRate), 직접 넣은 할인율(0% 포함)이 있으면 그것만(겹치지 않음), 4개 이상은 협의 금액(원)을 넣으면 그 금액이 최종.
// 개수·크기를 바꾸면 직접 할인율·협의 금액은 비움(자동으로 돌아감). 금액은 코드에 두지 않는다.
export type FocusCond = { counts: Record<string, number>; rate: number | null; nego: number | null };
export const FOCUS_DEFAULT: FocusCond = { counts: {}, rate: null, nego: null };
// 처음(아무것도 안 고름) = 가장 작은 크기 2개
export const focusCounts = (sizes: LSize[], c: FocusCond) => (lentigoCount(c.counts) || !sizes.length ? c.counts : { [sizes[0].id]: 2 });
export function focusCalc(sizes: LSize[], c: FocusCond) {
  const counts = focusCounts(sizes, c);
  const n = lentigoCount(counts);
  const normal = sizes.reduce((s, z) => s + z.price * Math.max(0, counts[z.id] ?? 0), 0);
  const auto = Math.round((lentigoRate(n) ?? 0) * 100);
  const manual = c.rate != null;
  const rate = manual ? Math.min(100, Math.max(0, c.rate!)) : auto;
  const off = Math.round(normal * rate / 100);
  const nego = n >= 4 && c.nego != null ? c.nego : null;
  return { counts, n, normal, auto, manual, rate, off, final: nego ?? normal - off, nego: nego != null, pending: n >= 4 && nego == null };
}
// 금액 차이 = 오른쪽 최종 − 왼쪽 최종 → 'N만원 추가' · 'N만원 절감' · '동일 금액'
export const diffText = (right: number, left: number, man: (won: number) => string) => (right === left ? '동일 금액' : `${man(Math.abs(right - left))}만원 ${right > left ? '추가' : '절감'}`);
// 협의 금액 칸(만원): 숫자와 소수점 하나만
export const manText = (s: string): string | null => { const t = s.replace(/[^\d.]/g, ''); if ((t.match(/\./g) ?? []).length > 1) return null; return t.replace(/^0+(?=\d)/, ''); };
// 크기 이름 → 짧게('1cm 초과 ~ 2cm 이하' → '2cm', '1cm 이하' → '1cm')
export const sizeShort = (size: string) => { const m = [...size.matchAll(/(\d+(?:\.\d+)?)\s*cm/gi)]; return m.length ? `${m[m.length - 1][1]}cm` : size; };
export const focusSize = (sizes: LSize[], id: string) => sizes.find(z => z.id === id) ?? sizes[0];
// 정상 = 1개당 × 개수, 할인 = 정상 × 할인율 ÷ 100(원 단위 반올림), 최종 = 정상 − 할인
export function focusTotal(unit: number, n: number, rate: number) {
  const normal = unit * Math.max(1, Math.floor(n));
  const off = Math.round(normal * Math.min(100, Math.max(0, rate)) / 100);
  return { normal, off, final: normal - off };
}
// 할인율 칸 글자 거르기: 숫자와 소수점 하나만, 100 넘으면 받지 않음(null = 이전 값 유지)
export function rateText(s: string): string | null {
  const t = s.replace(/[^\d.]/g, '');
  if ((t.match(/\./g) ?? []).length > 1) return null;
  const x = t.replace(/^0+(?=\d)/, '');
  if (x !== '' && x !== '.' && Number(x) > 100) return null;
  return x === '.' ? '0.' : x;
}
// 오른쪽: 등록된 스페셜 토닝 중 '추가 관리(1개)' 짝이 있는 기본 프로그램(3·4 — 1·2는 짝이 없어 안 들어감)
// 금액 = 기본 / 하나 고르면 '추가 관리(1개)' / 둘 다면 '추가 관리(2개)' 등록 금액 그대로(흑자 단독 금액·할인은 안 씀)
export type ToneSet = { base: LProgram; plus1: LProgram; plus2?: LProgram; label: string };
export type ToneCond = { base: string; lentigo: boolean; co2: boolean };
export function toneSets(list: LProgram[]): ToneSet[] {
  const out: ToneSet[] = [];
  for (const b of list) {
    if (!/스페셜 토닝/.test(b.name) || /추가/.test(b.name) || b.price == null) continue;
    const same = (p: LProgram) => p.name.startsWith(b.name) && p.price != null;
    const plus1 = list.find(p => same(p) && /추가 관리\(1개\)/.test(p.name));
    if (!plus1) continue;
    out.push({ base: b, plus1, plus2: list.find(p => same(p) && /추가 관리\(2개\)/.test(p.name)), label: b.name.replace(/\b0(\d)\b/, '$1') });
  }
  return out;
}
export const toneOf = (sets: ToneSet[], id?: string) => sets.find(t => t.base.id === id || t.plus1.id === id || t.plus2?.id === id);
export function tonePrice(t: ToneSet, c: Pick<ToneCond, 'lentigo' | 'co2'>) {
  if (c.lentigo && c.co2) return t.plus2?.price ?? null;
  return (c.lentigo || c.co2 ? t.plus1.price : t.base.price) ?? null;
}
// 화면 이름: 추가가 하나면 '스페셜 토닝 3 + 흑자 제거', 둘이면 이름은 그대로 + 아래 작은 줄
export const toneAdds = (c: Pick<ToneCond, 'lentigo' | 'co2'>) => [c.lentigo ? '흑자 제거' : '', c.co2 ? '얼굴 전체 CO₂ 제거' : ''].filter(Boolean);
// 등록 구성의 회차 합(횟수 숫자만)
export const visitSum = (items?: LItem[]) => (items ?? []).reduce((s, i) => s + (typeof i.qty === 'number' ? i.qty : 0), 0);
// 오른쪽 짝: 등록된 스페셜 토닝의 '추가 관리(1개)' 상품(여럿이면 등록 순서 첫 번째)
export const toningPlus = <T extends LProgram>(list: T[]): T | undefined => list.find(p => /스페셜 토닝/.test(p.name) && /추가 관리\(1개\)/.test(p.name));
export const isToningPlus = (p?: LProgram) => !!p && /스페셜 토닝/.test(p.name) && /추가 관리\(1개\)/.test(p.name);
