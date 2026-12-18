// 추가 시술(2026-12-11 사용자 '프로그램 비교 페이지 디자인 및 기능 수정 요청' 02~06): 비교 카드마다 등록된 다른 프로그램을 더해서
// 이름(기본 + 추가) · 최종 적용가 · 시술 구성(차이)을 한 번에 — 새 가격표 없이 price_programs 그대로, 이번 상담에만(저장 안 함)
import { rePrice } from './consultMode.ts';
import { tierExcluded, tierPrice } from './eventCompare.ts';
import type { PrepaidTier } from './prepaid.ts';
import { RE_EXCLUDED, reNameBlocked } from './consultMode.ts';

type Item = { name: string; qty: number | null; label?: string };
export type Prog = { id: string; name: string; category: string; line?: string | null; price: number | null; items?: Item[] | null };
export type Add = Prog & { joint?: boolean }; // joint = 리프팅 병행 고객가로 바꿔 넣은 것

export const JOINT = /\s*·\s*리프팅 병행$/;
export const LIFT_DEV = ['울쎄라', '올리지오', '세르프'];
const norm = (s: string) => s.replace(/\s+/g, '').replace(/[()]/g, '').toLowerCase();

// 고를 수 있는 것: 이벤트(따로 비교) · '… · 리프팅 병행'(병행 고객가는 저절로 바꿔 넣음)은 목록에서 빼고 나머지 등록 프로그램 전부
export const addPool = (all: Prog[]) => all.filter(p => p.category !== '이벤트' && !JOINT.test(p.name));
export const isLifting = (base?: Prog | null) => !!base && (base.category === '리프팅' || (base.items ?? []).some(i => LIFT_DEV.some(d => i.name.includes(d))));
// 병행 고객가(사용자 '병행 고객가 연동'): 기본이 리프팅이고 같은 이름의 '… · 리프팅 병행'이 등록돼 있으면 그 금액·구성
export function resolveAdd(p: Prog, all: Prog[], lifting: boolean): Add {
  if (!lifting) return p;
  const v = all.find(q => JOINT.test(q.name) && norm(q.name.replace(JOINT, '')) === norm(p.name));
  return v ? { ...p, price: v.price, items: v.items?.length ? v.items : p.items, joint: true } : p;
}

// 기본 프로그램에 이미 든 시술(' + '로 나눈 낱개 이름이 같은 것) — 상담 설정에서만 보임
const parts = (items?: Item[] | null) => (items ?? []).flatMap(i => i.name.split(/\s*\+\s*/)).map(s => s.trim()).filter(Boolean);
export function dupWith(baseItems: Item[] | null | undefined, add: Prog): string[] {
  const have = new Set(parts(baseItems).map(norm));
  return Array.from(new Set(parts(add.items).filter(n => have.has(norm(n)))));
}

// 구성 = 기본 + 추가(같은 비교 줄 규칙으로 차이만 보임)
export const mergeItems = (base: Item[] | null | undefined, adds: Add[]) => [...(base ?? []), ...adds.flatMap(a => a.items ?? [])];

// 금액: 할인되는 몫(D)과 안 되는 몫(N)을 나눠 D에만 할인 한 번 — 중복 할인 안 됨
//  · 재등록 5%: 필러·보톡스·제모·이벤트·선결제 탭과 병행 고객가·리프팅 고객가는 제외(끝자리 다 받음, rePrice)
//  · 선결제권: tierExcluded(이벤트·제모 패키지·리프팅 고객/병행) 제외, 병행 고객가로 넣은 것도 제외
export type Part = { price: number | null; category?: string; name?: string; line?: string | null; joint?: boolean };
export type Rule = { kind: 'none' } | { kind: 're' } | { kind: 'tier'; tier: PrepaidTier | 0 };
const offFor = (p: Part, r: Rule) => r.kind === 're' ? RE_EXCLUDED.has(p.category ?? '') || !!p.joint || tierExcluded({ category: p.category, name: p.name, line: p.line ?? undefined }) || reNameBlocked(p.name)
  : r.kind === 'tier' ? !r.tier || !!p.joint || tierExcluded({ category: p.category, name: p.name, line: p.line ?? undefined }) : true;
export function priceOf(parts: Part[], r: Rule): { full: number | null; final: number | null; discounted: boolean } {
  if (!parts.length || parts.some(p => p.price == null)) return { full: null, final: null, discounted: false };
  let d = 0, n = 0;
  for (const p of parts) (offFor(p, r) ? (n += p.price!) : (d += p.price!));
  const full = d + n;
  if (!d) return { full, final: full, discounted: false };
  const dd = r.kind === 're' ? rePrice(d)! : r.kind === 'tier' && r.tier ? tierPrice(d, r.tier)! : d;
  return { full, final: dd + n, discounted: dd !== d };
}
