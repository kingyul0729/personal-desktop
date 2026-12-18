// 선결제권 적용 금액 비교 + 시술 추가(2026-12-16 밤 사용자 그림 '선결제권 적용 금액 비교'):
// 가격을 누르면 그 시술 한 줄로 시작 → [+ 시술 추가]로 다른 가격표의 시술을 더함(검색·탭별), 줄마다 회수 바꾸기·빼기.
// 합계 = 줄 금액 합. 할인은 할인되는 줄의 합에 한 번(300·400·500만원권), 할인 제외 줄(이벤트가·제모 패키지·리프팅 고객가 등)은 그대로 더함.
// 금액은 모두 가격표 위치 자료(/api/unit-prices?kind=spots)에서 — 코드에 금액 없음.
import { countOf, countSiblings, docOf, tierPrices, type PriceSpot, type SpotSheet } from './priceTier';
import { tierExcluded } from './eventCompare';
import { rePrice, reNameBlocked } from './consultMode';

// 줄 이름: 회수 묶음이면 회수를 뺀 이름, ' · ' 뒤는 작은 회색(부위·제품), 끝 '2cc'·'600샷'도 작은 글자
export function splitName(label: string, dropCount = false) {
  let base = label;
  if (dropCount) { const c = countOf(label); if (c) base = c.key.replace(/\s*·\s*#\s*$/, '').replace(/#/, '').replace(/\s{2,}/g, ' ').replace(/\s*·\s*·\s*/g, ' · ').trim(); }
  const [head, ...rest] = base.split(' · ');
  const m = head.match(/^(.*?)\s+(\d+(?:\.\d+)?\s*(?:cc|ml))$/);
  const name = m ? m[1] : head;
  const sub = [m?.[2], ...rest].filter(Boolean).join(' · ');
  return { name, sub };
}

export type CartTab = 'program' | 'single';
export type CartVariant = { label: string; price: number; n: number | null; bases?: PriceSpot[] };
export type CartItem = {
  key: string; cat: string; name: string; sub: string; doc: string; tab?: CartTab;
  variants: CartVariant[]; pick: number; blocked: boolean; single?: boolean; // single = 1회 시술 단가표(1회라 재티켓팅 없음)
  basePick?: number; // 추가 금액 가격(흉터 '양볼 시술 시 추가', 스킨부스터 + LDM)의 더하는 시술 고르기 — 회수마다 variants[].bases
};

const basesIn = (spots: PriceSpot[], sp: PriceSpot) => (sp.base ?? []).map(l => spots.find(o => o.label === l && !o.base)).filter((o): o is PriceSpot => !!o);
const variantsOf = (list: PriceSpot[], spots: PriceSpot[]): CartVariant[] => list.map(s => { const b = basesIn(spots, s); return { label: s.label, price: s.price, n: list.length > 1 ? countOf(s.label)?.n ?? null : null, ...(b.length ? { bases: b } : {}) }; });
const docName = (d: string) => d === 'main' ? '대표 원장님' : d === 'sub' ? '부원장님' : '';

// 누른 가격 한 줄(같은 그림의 회수만 다른 가격은 회수 바꾸기)
export function itemFromSpot(spot: PriceSpot, spots: PriceSpot[], cat: string, sheetName = ''): CartItem {
  const sibs = countSiblings(spots, spot);
  const { name, sub } = splitName(spot.label, sibs.length > 1);
  const doc = docOf(sheetName);
  return { key: `${cat}|${doc}|${sibs.length > 1 ? countOf(spot.label)!.key : spot.label}`, cat, name, sub: [docName(doc), sub].filter(Boolean).join(' · '), doc,
    variants: variantsOf(sibs, spots), pick: Math.max(0, sibs.indexOf(spot)), blocked: !!spot.blocked || tierExcluded({ category: cat, name: spot.label }), basePick: 0, ...(/단가표/.test(sheetName) ? { single: true } : {}) };
}

// 더할 수 있는 시술 목록: 모든 가격표 위치 자료에서 — 가로·세로 같은 가격은 하나로, 회수만 다른 가격은 한 줄(회수 바꾸기),
// 같은 이름인데 원장님마다 금액이 다르면 원장님 이름을 작은 글자로. 탭 순서는 자료 순서.
export function buildCatalog(sheets: SpotSheet[]): CartItem[] {
  const out = new Map<string, CartItem>();
  for (const sh of sheets) {
    for (const sp of sh.spots) {
      if (sp.table) continue;
      const it = itemFromSpot(sp, sh.spots, sp.group || sh.folder, sh.name);
      it.tab = /단가표/.test(sh.folder) ? 'single' : 'program'; // 1회 시술 단가표 = 개별 시술(카테고리는 가격마다 group)
      it.variants = it.variants.map(({ bases: _b, ...v }) => v); // 목록에서는 그 시술 금액만(더하는 시술은 따로 고름)
      const was = out.get(it.key);
      if (!was) { out.set(it.key, it); continue; }
      for (const v of it.variants) if (!was.variants.some(o => o.label === v.label && o.price === v.price)) was.variants.push(v);
    }
  }
  const list = [...out.values()];
  for (const it of list) {
    it.variants.sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
    it.pick = 0;
    // 같은 회수가 두 금액이면(같은 이름, 다른 원장님 자료가 원장님 표시 없이 들어온 경우) 금액이 다른 것은 따로 보이지 않게 첫 것만
    const seen = new Set<string>(); it.variants = it.variants.filter(v => { const k = String(v.n); if (seen.has(k)) return false; seen.add(k); return true; });
    if (it.variants.length < 2) it.variants = it.variants.map(v => ({ ...v, n: null }));
  }
  return list;
}

// 2026-12-16 밤 사용자 '시술 추가 — 프로그램 / 개별 시술 탭, 부위별·회차별 가격은 아코디언': 같은 탭·카테고리·이름이면 한 시술로 묶음
// (부위·제품·원장님 = parts, 회차 = 각 part의 variants — 등록 금액 그대로). 가격이 하나뿐이면 누르면 바로 더함.
export const PROGRAM_CATS = ['색소', '스킨부스터', '여드름', '홍조', '흉터', '리프팅', '보톡스', '제모'];
export const SINGLE_CATS = ['색소', '홍조', '여드름', '흉터·모공', '피부관리'];
export type CartGroup = { key: string; tab: CartTab; cat: string; name: string; parts: CartItem[] };
export function groupCatalog(items: CartItem[]): CartGroup[] {
  const out = new Map<string, CartGroup>();
  for (const it of items) {
    const tab = it.tab ?? 'program', k = `${tab}|${it.cat}|${it.name}`;
    const g = out.get(k) ?? { key: k, tab, cat: it.cat, name: it.name, parts: [] };
    g.parts.push(it); out.set(k, g);
  }
  return [...out.values()];
}
export const groupSingle = (g: CartGroup) => g.parts.length === 1 && g.parts[0].variants.length === 1;
export const matchGroup = (g: CartGroup, q: string) => g.parts.some(p => matchItem(p, q));

export const itemBases = (it: CartItem) => it.variants[it.pick].bases ?? [];
export const itemBase = (it: CartItem) => { const b = itemBases(it); return b.length ? b[Math.min(it.basePick ?? 0, b.length - 1)] : undefined; };
export const itemPrice = (it: CartItem) => it.variants[it.pick].price + (itemBase(it)?.price ?? 0);

// 재티켓팅 5%가 되는 줄(2026-12-18 사용자): 할인 제외(blocked)·1회 시술 단가표·1회·추가 관리·여드름 4회·토닝 + 비타민 관리는 안 됨 — 고른 회수의 이름으로
export const reOk = (it: CartItem) => !it.blocked && !it.single && !reNameBlocked(it.variants[it.pick].label);

// 제모 부위 패키지(2026-12-18 사용자 '정해진 패키지만이 아니라 여러 조합'): 제모 5회 부위가 2개면 합에서 10%, 3개면 20%(4부위 이상은 패키지 없음).
// 얼굴·신체 섞어도 됨, 겨드랑이·인중·입술 밑이 든 부위는 셈에서 빼고 할인도 안 함. 선결제권·재티켓팅과 겹치지 않음 — 따로 보여 주고 상담 때 고름.
export const pkgPart = (it: CartItem) => { const v = it.variants[it.pick];
  return /제모/.test(it.cat) && !it.blocked && (v.n === 5 || /(^|[^\d])5회/.test(v.label)) && !/겨드랑이|인중|입술/.test(v.label); };
export function hairPkg(items: CartItem[]) {
  const parts = items.filter(pkgPart), rate = parts.length === 2 ? 10 : parts.length === 3 ? 20 : 0;
  if (!rate) return null;
  const save = Math.round(parts.reduce((s, it) => s + itemPrice(it), 0) * rate / 100);
  const total = items.reduce((s, it) => s + itemPrice(it), 0);
  return { n: parts.length, rate, save, won: total - save };
}

// 합계와 권종별 적용가: 할인되는 줄 합에 한 번(원 단위 반올림), 할인 제외 줄은 그대로.
// 재티켓팅 5%는 재티켓팅 탭(reTab) 시술 줄에만 — 나머지는 그대로.
export function cartTotals(items: CartItem[], reTab?: (cat: string) => boolean) {
  const total = items.reduce((s, it) => s + itemPrice(it), 0);
  const disc = items.filter(it => !it.blocked).reduce((s, it) => s + itemPrice(it), 0);
  const tiers = disc > 0 ? tierPrices(disc).map(x => ({ ...x, won: x.won + total - disc })) : [];
  const reBase = reTab ? items.filter(it => reOk(it) && reTab(it.cat)).reduce((s, it) => s + itemPrice(it), 0) : 0;
  const re = reBase > 0 ? { won: rePrice(reBase)! + total - reBase, save: reBase - rePrice(reBase)! } : null;
  return { total, disc, tiers, re };
}

// 검색: 띄어쓰기 무시, 이름·작은 글자·탭 이름에서
const flat = (s: string) => s.replace(/\s+/g, '').toLowerCase();
export const matchItem = (it: CartItem, q: string) => !q.trim() || flat(`${it.name}${it.sub}${it.cat}${it.variants.map(v => v.label).join('')}`).includes(flat(q));

// 결제 금액 화면(2026-12-18 사용자 '할인 적용과 추가 충전 분리'): 할인(없음·재등록 5%·선결제 10·15·20%)과 추가 충전(없음·300·400·500만원)은 따로 고름.
// 할인은 할인 대상 줄 합에 한 번(선결제권 = tierExcluded 뺀 줄 · 재등록 = 재티켓팅 되는 줄 reOk), 비교 화면과 같은 계산(tierPrice 반올림·rePrice 올림).
// 사용 가능 잔액 = 기존 잔액 + 추가 충전 → 차감 = min(잔액, 할인 후 금액) · 시술 후 잔액 = max(잔액 − 할인 후, 0) · 부족 = max(할인 후 − 잔액, 0) · 오늘 결제 = 추가 충전 + 부족. 모두 원 단위.
export type PayRate = 0 | 're' | 'pkg' | 300 | 400 | 500;
export function payCalc(items: CartItem[], rate: PayRate, balance: number, charge: number, reTab: (cat: string) => boolean = () => true) {
  const total = items.reduce((s, it) => s + itemPrice(it), 0);
  const target = rate === 0 || rate === 'pkg' ? 0 : items.filter(it => rate === 're' ? reOk(it) && reTab(it.cat) : !it.blocked).reduce((s, it) => s + itemPrice(it), 0);
  const discount = rate === 'pkg' ? hairPkg(items)?.save ?? 0 : !target ? 0 : rate === 're' ? target - rePrice(target)! : target - tierPrices(target)[rate === 300 ? 0 : rate === 400 ? 1 : 2].won;
  const after = total - discount;
  const usable = Math.max(0, balance) + charge;
  const deduct = Math.min(usable, after);
  const remain = Math.max(usable - after, 0);
  const short = Math.max(after - usable, 0);
  return { total, discount, after, usable, deduct, remain, short, today: charge + short };
}
