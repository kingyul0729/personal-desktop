// 상담 유형(2026-12-10 사용자 '프로그램 비교 페이지 수정 요청' 01~05):
// 첫 등록 = '프로그램 비교'(↔, PROGRAM A / B, 다른 부분은 좌우 모두 강조색)
// 재등록 = '프로그램 연계'(→, 기존 프로그램 / 추천 프로그램, 왼쪽은 강조 없이 오른쪽에서 더해지거나 바뀐 것만 강조, 오른쪽 금액에 재등록 할인 5%)
// 구성은 늘 차이 나는 줄만(같은 줄 숨김, '차이만 보기' 없음), 차이가 하나도 없거나 구성을 생략하는 프로그램이면 시술 구성 상자 전체를 숨김.
import type { CompareRow } from './programCompare.ts';
import { cellDiff, rowDiff } from './eventCompare.ts';

export type Consult = 'first' | 're';
export const RE_RATE = 5;
// 재등록 할인 제외(사용자): 필러 · 보톡스 · 이벤트 · 선결제권 — 제모는 2026-12-18 사용자 '제모 전체(부위 패키지 할인·1회 빼고) 재티켓팅 5%'로 뺌
export const RE_EXCLUDED = new Set(['필러', '보톡스', '이벤트', '선결제']);
// 재티켓팅 5% 안 되는 관리(2026-12-18 사용자 '할인이 들어간 관리·추가관리·1회는 5% 안 됨'): 모든 1회(제모·스킨부스터 포함) · 추가 관리 ·
// 여드름 4주(여드름 프로그램 4회 — 카프리 레이저를 더한 4회는 됨) · 문신 제거 · 토닝 + 비타민 관리(99만원). 할인이 들어간 것(이벤트가·제모 부위 패키지·리프팅 고객가)은 tierExcluded로 따로 빠짐
export const reNameBlocked = (name = '') => /(^|[^\d.])1회/.test(name) || /추가/.test(name) || /^여드름\s*프로그램\s*4회(?!\s*\+)/.test(name) || /문신/.test(name) || /^토닝\s*\+\s*비타민\s*관리/.test(name);
// 끝자리를 버리거나 반올림하지 않고 다 받음(사용자 '반올림하지 말고 다 받아야') — 원 아래가 생기면 올려서 원 단위
export const rePrice = (price: number | null) => (price == null ? null : Math.ceil((price * (100 - RE_RATE)) / 100 - 1e-9));

// 구성 표시 생략(사용자 03): 보톡스 · 필러 · 제모 · 스킨보톡스. 흑자 제거끼리는 구성이 같아 저절로 숨고, 다른 레이저와 비교하면 보임
const NO_COMP = new Set(['보톡스', '필러', '제모']);
export const skipComp = (p?: { category?: string; name?: string } | null) => !!p && (NO_COMP.has(p.category ?? '') || /스킨\s*보톡스/.test(p.name ?? ''));

export const diffRows = (rows: CompareRow[]) => rows.filter(rowDiff);

// 칸마다 강조할 곳: 한쪽에만 있으면 이름·횟수·작은 줄 모두, 둘 다 있으면 이름은 그대로 두고 다른 부분(횟수 · 작은 줄 · 붙은 관리)만
export type Marks = { name: boolean; count: boolean; subs: boolean[]; add: boolean };
export function marksOf(r: CompareRow, side: 'a' | 'b', mode: Consult): Marks | null {
  const c = r[side], o = r[side === 'a' ? 'b' : 'a'];
  if (!c) return null;
  if (mode === 're' && side === 'a') return { name: false, count: false, subs: c.subs.map(() => false), add: false };
  if (!o) return { name: true, count: true, subs: c.subs.map(() => true), add: !!c.add };
  return { name: false, count: cellDiff(c, o), subs: c.subs.map(t => !o.subs.includes(t)), add: !!c.add && c.add !== (o.add ?? '') };
}
