import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeftRight, ArrowRight, ChevronDown, Minus, Pencil, Plus, Trash2, X } from 'lucide-react';
import { KittyDialog } from './KittyDialog';
import { askConfirm } from './AlertDialog';
import { SavingMark } from './Feedback';
import { ListPicker, ProgramPicker, type PickAdds } from './ProgramPicker';
import { AddPanel } from './AddPanel';
import { addPool, dupWith, isLifting, mergeItems, priceOf, resolveAdd, type Add, type Part, type Rule } from '../addOns';
import { LIFT_DEV, boostDesc, compareRows, type Cell, type CompareRow } from '../programCompare';
import { EVENT_CAT, PREPAID_CAT, HIDDEN, TIERS, eventGroups, includeOnly, liveEvents, manwon } from '../eventCompare';
import { pickProgram, type CostProg } from '../costPairs';
import { RE_RATE, diffRows, marksOf, skipComp, type Consult } from '../consultMode';
import { prepaidDiscountRates, type PrepaidTier } from '../prepaid';
import { FOCUS_DEFAULT, LENTIGO_ID, PICO_ROW, addonPair, toneOf, toneSets, type ToneCond, lentigoCount, lentigoProgram, lentigoSizes, lentigoTotal, picoQty, withLentigo, withPicoRow, type FocusCond } from '../lentigoCompare';
import { AcneFocus, LentigoFocus, TripleCompare } from './FocusCompare';
import { acneSet, isAcne4, isAcne6, type AcneOpt } from '../acneFocus';

// 프로그램 비교(2026-11-26 사용자 그림·밤 공통 기준, 상담용): 탭 고르기 → 가운데 제목 → 프로그램 카드 둘(이름 = 고르기, 가격 알약, 라인이 다르면 라인 이름표 —
// 두 카드 같은 층 높이·같은 색) → 시술 구성(A 횟수 | 시술 항목 | B 횟수, 줄 만들기는 programCompare.ts) → 안내 한 줄 → 맨 아래 '프로그램 특징'(desc) 좌우.
// 가격 차이 상자·추천 순위·우수 표시·할인율은 넣지 않는다.
// 숫자는 가격표 그림이 아니라 price_programs(앱에서 적거나 파일로 넣음).
export type ProgramItem = { name: string; qty: number | null; label?: string };
export type Program = { id: string; category: string; name: string; price: number | null; items: ProgramItem[]; line?: string; desc?: string; fit?: string };
export type ProgramLine = { id: string; category: string; name: string; feature: string; fit: string };
export type ProgramData = { programs: Program[]; lines: ProgramLine[] };
export const emptyPrograms: ProgramData = { programs: [], lines: [] };

const asData = (d: Partial<ProgramData> | null): ProgramData => ({ programs: d?.programs ?? [], lines: d?.lines ?? [] });
export async function loadPrograms(): Promise<ProgramData> {
  const r = await fetch('/api/price-programs', { cache: 'no-store' });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw new Error(d?.error || '프로그램을 불러오지 못했어요.');
  return asData(d);
}
export async function sendPrograms(body: unknown): Promise<ProgramData> {
  const r = await fetch('/api/price-programs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw new Error(d?.error || '저장하지 못했어요.');
  return asData(d);
}
const BOOST = /\s*·\s*리프팅 병행$/;
const boostName = (p: Program) => p.name.replace(BOOST, '');

export const won = manwon;
// 이름 끝 '(대표 원장님)' 같은 원장님 괄호는 이름 아래 작은 회색 줄(2026-11-29 사용자 시안 — 이벤트 비교 카드)
const DOC = /\s*\(([^()]*원장님)\)\s*$/;
const docSplit = (n?: string): [string, string] => { const m = (n ?? '').match(DOC); return m ? [(n ?? '').replace(DOC, ''), m[1]] : [n ?? '', '']; };
// 스킨부스터 더하기는 프로그램 선택 팝업 안 접힘 칸에서(2026-11-29 사용자 '아코디언으로, 안에서 다 해결' — 카드의 스킨부스터 상자 대신), 카드엔 이름 아래 '+ 힐로웨이브 1회'
const boostExtra = (list: Program[], value: string, onChange: (v: string) => void, when?: (cat: string) => boolean) => ({ title: '스킨부스터', none: '없음', value, onChange, when, options: list.map(x => ({ id: x.id, label: boostName(x), note: `+${won(x.price ?? null)}` })) });
// 비교 화면 금액은 모두 만원 단위(2026-11-28 사용자)
// 추가 시술(2026-12-11 사용자 02~06): 카드마다 더한 프로그램 id — 이번 상담에만(저장 안 함), 탭을 바꾸면 비움
function useAdds(programs: Program[] | null) {
  const all = programs ?? [];
  const [ids, setIds] = useState<[string[], string[]]>([[], []]);
  const [panel, setPanel] = useState<0 | 1 | null>(null);
  const pool = useMemo(() => addPool(all) as Program[], [programs]);
  const byId = useMemo(() => new Map(all.map(p => [p.id, p])), [programs]);
  const listOf = (i: 0 | 1, base?: Program | null): Add[] => ids[i].map(id => byId.get(id)).filter((p): p is Program => !!p).map(p => resolveAdd(p, all, isLifting(base)));
  const set = (i: 0 | 1, v: string[]) => setIds(o => { const n: [string[], string[]] = [o[0], o[1]]; n[i] = v; return n; });
  const picker = (i: 0 | 1, base?: Program | null): PickAdds => ({
    items: listOf(i, base).map(x => { const dup = dupWith(base?.items, x); return { id: x.id, label: x.name, note: `${x.joint ? '병행 고객가 ' : ''}${won(x.price)}`, warn: dup.length ? `기본 포함: ${dup.join(', ')}` : undefined }; }),
    onOpen: () => setPanel(i), onRemove: id => set(i, ids[i].filter(x => x !== id)),
  });
  const panelView = (side: (i: 0 | 1) => string, base: (i: 0 | 1) => Program | null | undefined) => panel == null ? null : <AddPanel pool={pool} value={ids[panel]} side={side(panel)} baseItems={base(panel)?.items} resolve={p => resolveAdd(p, all, isLifting(base(panel)))} onApply={v => { set(panel, v); setPanel(null); }} onClose={() => setPanel(null)} />;
  return { ids, clear: () => setIds([[], []]), listOf, picker, panelView };
}
// 카드 이름 아래 더한 시술 '+ 이름'(프로그램명 = 기본 + 추가)
const addNames = (xs: Add[]) => xs.map(x => <small key={x.id} className="pcz-boostname">+ {svName(x.name)}</small>);
const partOf = (p: { price: number | null; category?: string; name?: string; line?: string | null } | null | undefined, joint = false): Part => ({ price: p?.price ?? null, category: p?.category, name: p?.name, line: p?.line, joint });

export type CompareStart = { members: CostProg[]; label?: string; doc?: string | null; n: number };
// bare = 비용 비교 페이지 안(2026-12-19 사용자 '프로그램 비교로 바로 안 넘어가게, 다른 개념이니 개별 페이지'): 탭 고르기 없음, 고른 탭을 기기에 기억하지 않음
export function ProgramCompare({ onCategory, start, bare }: { onCategory?: (cat: string, names: string[]) => void; start?: CompareStart | null; bare?: boolean } = {}) {
  const [data, setData] = useState<ProgramData | null>(null);
  const programs = data?.programs ?? null;
  const [error, setError] = useState('');
  const [cat, setCat] = useState(() => { if (bare) return ''; try { return localStorage.getItem('price-compare-cat') || ''; } catch { return ''; } });
  const [pick, setPick] = useState<[string, string]>(['', '']);
  const [consult, setConsult] = useState<Consult>('first'); // 상담 유형(2026-12-10 사용자): 처음엔 첫 등록, 기기에 기억 안 함
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [setting, setSetting] = useState(false);
  const [acneOpt, setAcneOpt] = useState<AcneOpt>('none'); // 여드름 4주 카프리 추가(2026-12-18) — 이번 상담에만, 탭을 바꾸거나 다시 열면 '추가 없음'
  const [focus, setFocus] = useState<FocusCond>(FOCUS_DEFAULT); // 흑자 집중 치료 비교의 적용된 조건(2026-12-18) — 탭을 바꾸거나 다시 열면 기본(가장 작은 크기 2개 · 자동 할인)
  const [tone, setTone] = useState<ToneCond | null>(null); // 오른쪽 스페셜 토닝 3·4 + 추가 치료(2026-12-18 밤) — 비어 있으면 고른 프로그램에서
  const add = useAdds(programs);
  const [boost, setBoost] = useState<[string, string]>(['', '']); // 리프팅 탭: 카드마다 더한 스킨부스터(2026-11-29 사용자 그림 — 리프팅 금액 + 스킨부스터 금액, 구성도 합침)
  useEffect(() => { loadPrograms().then(setData).catch(e => setError((e as Error).message)); }, []);
  const cats = useMemo(() => { const c = Array.from(new Set((programs ?? []).map(p => p.category))); return c.length ? [...c, PREPAID_CAT] : c; }, [programs]); // '선결제' = 정가 | 선결제권 할인 비교(2026-11-28 사용자 '선결제 비교 탭 추가')
  const category = cats.includes(cat) ? cat : cats[0] ?? '';
  useEffect(() => { if (category && !bare) { try { localStorage.setItem('price-compare-cat', category); } catch { /* 이 기기 편의 */ } } }, [category]);
  const raw = (programs ?? []).filter(p => p.category === category);
  // 흑자 제거(2026-11-27 사용자): 크기별 흑자 프로그램을 '흑자 제거' 하나로 — 크기별 개수 × 등록된 1개당 금액
  const sizes = lentigoSizes(raw);
  const sizesOk = sizes.length > 0;
  const cnt = sizes.length && !lentigoCount(counts) ? { [sizes[0].id]: 1 } : counts;
  const lentigo = lentigoProgram(sizes, cnt, category) as Program | null;
  // 리프팅 병행 스킨부스터('… · 리프팅 병행', 2026-11-29 사용자 그림): 따로 고르는 프로그램이 아니라 리프팅 카드에 더하는 것 — 금액은 더하고 구성은 합침, 설명은 아래에 이어서
  const boosters = category === '리프팅' ? raw.filter(p => BOOST.test(p.name)) : [];
  const list = withLentigo(boosters.length ? raw.filter(p => !BOOST.test(p.name)) : raw, lentigo);
  // 리프팅도 왼쪽·오른쪽 모두 전체 프로그램에서 고름(2026-11-28 사용자 '다 보여주는 걸로' — 11-27의 단독 | 조합 나누기 대체)
  // 국산·수입 라인이 둘 다 있는 탭(보톡스·필러, 2026-11-28 사용자 '고정으로 각각 국산 수입'): 왼쪽은 국산, 오른쪽은 수입 — 왼쪽을 바꾸면 오른쪽은 같은 시술의 수입 제품으로
  const kr = (p: Program) => /국산/.test(p.line ?? ''), im = (p: Program) => /수입/.test(p.line ?? '');
  const origin = list.some(kr) && list.some(im);
  const baseOf = (p?: Program) => (p?.name ?? '').replace(/\s*\([^()]*\)$/, '');
  const listA = origin ? list.filter(kr) : list;
  const listB = origin ? list.filter(im) : list;
  // 가격표에서 길게 눌러 고른 비교가 이 탭 고르기 목록에 없는 프로그램이면(다른 탭·국산/수입 칸 밖) 그 프로그램을 그대로 그 자리에 — 고르기로 바꾸면 풀림
  const [xo, setXo] = useState<[Program | null, Program | null]>([null, null]);
  const [triple, setTriple] = useState<{ label?: string; progs: Program[] } | null>(null); // 3종 비교(스킨부스터 3종)
  const a = xo[0] ?? listA.find(p => p.id === pick[0]) ?? listA[0];
  const b = xo[1] ?? listB.find(p => p.id === pick[1]) ?? (origin ? listB.find(p => baseOf(p) === baseOf(a)) ?? listB[0] : listB === list ? list[1] ?? list[0] : listB[0]);
  useEffect(() => { onCategory?.(category, [a?.name, b?.name].filter((x): x is string => !!x)); }, [category, a?.name, b?.name]);
  // 가격표 아래 페이지 표시 바를 길게 눌러 고른 비용 비교(2026-12-19 사용자): 그 탭으로 바꾸고 두 프로그램을 이름으로 골라 둠 — 흑자·여드름 4/6주는 전용 화면이 저절로
  const seen = useRef(0), [want, setWant] = useState<CompareStart | null>(null);
  useEffect(() => {
    if (!start || !programs || start.n === seen.current || !start.members.length) return;
    seen.current = start.n; setCat(start.members[0].cat); setPick(['', '']); setXo([null, null]); add.clear(); setFocus(FOCUS_DEFAULT); setTone(null); setAcneOpt('none'); setTriple(null);
    if (start.members.length > 2) { // 3종 비교: 등록 프로그램을 이름 낱말로 찾아 세 칸
      const pool = programs.filter(p => !BOOST.test(p.name));
      const progs = start.members.map(m => pickProgram(pool.filter(p => p.category === m.cat), m.find, start.doc) ?? pickProgram(pool, m.find, start.doc)).filter((p): p is Program => !!p);
      if (progs.length === start.members.length) setTriple({ label: start.label, progs });
      return;
    }
    setWant(start);
  }, [start?.n, programs]);
  useEffect(() => {
    if (!want || category !== want.members[0].cat || !programs) return;
    setWant(null);
    const ids: [string, string] = ['', ''], over: [Program | null, Program | null] = [null, null];
    want.members.slice(0, 2).forEach((m, i) => {
      const side = m.cat === category ? pickProgram(i ? listB : listA, m.find, want.doc) : undefined;
      if (side) { ids[i] = side.id; return; }
      const inCat = m.cat === category ? list : programs.filter(p => p.category === m.cat && !BOOST.test(p.name));
      over[i] = pickProgram(inCat, m.find, want.doc) ?? pickProgram(programs.filter(p => !BOOST.test(p.name)), m.find, want.doc) ?? (m.cat === category ? null : inCat[0] ?? null);
    });
    setPick(ids); setXo(over);
  }, [want, category]);
  // 카드의 라인 이름표는 없앰(2026-11-28 사용자 그림 '삭제')
  // 구성 없는 프로그램끼리(보톡스, 2026-11-27 사용자 그림): 시술 구성 상자·카드 라인 이름표 없이, 설명 제목 = 시술 이름 + 라인 이름, 마지막 설명 묶음(톡신 설명)에 밑줄
  const noItems = !a?.items?.length && !b?.items?.length && a?.id !== LENTIGO_ID && b?.id !== LENTIGO_ID;
  // 흑자 제거를 고르면 짝(스페셜 토닝 추가 관리(1개))이 저절로 반대쪽에(2026-12-18 사용자 '별도로 검색·선택하지 않아도')
  const tsets = toneSets(raw);
  const tplus = tsets[0]?.plus1;
  const acne = category === '여드름' ? acneSet(raw) : null; // 여드름 4주를 고르면 6주가 저절로 반대쪽에(2026-12-18 사용자)
  const choose = (i: 0 | 1, id: string) => { setXo(o => (i ? [o[0], null] : [null, o[1]])); setPick(() => { const n: [string, string] = [a?.id ?? '', b?.id ?? '']; n[i] = id; if (origin && i === 0) n[1] = ''; if (id !== LENTIGO_ID) setTone(null); if (id === LENTIGO_ID && tplus && sizesOk) return [LENTIGO_ID, tplus.id]; if (acne && id === acne.a4.id) return [acne.a4.id, acne.a6.id]; return n; }); };

  if (error) return <div className="pb-empty">{error}</div>;
  if (!programs) return <div className="pb-empty"><SavingMark /></div>;
  const toCat = (c: string) => { setCat(c); setPick(['', '']); setXo([null, null]); setTriple(null); add.clear(); setFocus(FOCUS_DEFAULT); setTone(null); setAcneOpt('none'); };
  if (category === PREPAID_CAT) return <PrepaidCompare programs={programs} cats={cats} onCat={toCat} />;
  if (category === EVENT_CAT) return <EventCompare programs={programs} lines={data?.lines ?? []} onData={setData} cats={cats} onCat={toCat} />;
  if (!list.length) return <div className="pb-empty">기록 없음</div>;
  const lmode = a?.id === LENTIGO_ID || b?.id === LENTIGO_ID;
  // 흑자 비교에서 스페셜 토닝 기본형을 고르면 등록된 '추가 관리(1개)'(PICO 532 흑자 제거 추가) 상품으로 보여 줌 — 금액을 따로 더하지 않음
  const eff = (p?: Program) => { if (!p || !lmode || p.id === LENTIGO_ID) return p; const ap = addonPair(p, raw); return ap && p.id === ap.base.id ? ap.plus as Program : p; };
  const view = (p?: Program) => (p && lmode && p.id !== LENTIGO_ID ? withPicoRow(p) as Program : p);
  const sel = [a?.id ?? '', b?.id ?? ''];
  // 흑자 집중 치료 ↔ 스페셜 토닝 + 흑자 제거(추가 관리 1개)일 때만 전용 화면 '치료 범위 및 비용 비교'(2026-12-18 사용자 문서·그림) — 흑자는 늘 왼쪽
  const li = a?.id === LENTIGO_ID ? 0 : b?.id === LENTIGO_ID ? 1 : -1;
  const tset = li < 0 ? undefined : toneOf(tsets, (li ? a : b)?.id);
  const pickOf = (i: 0 | 1) => (children: ReactNode) => <ProgramPicker label={`프로그램 ${i + 1}`} value={sel[i]} onChange={v => choose(i, v)} show={svName} options={pickOpts(category, i ? listB : listA)}><b>{children}</b></ProgramPicker>;
  const catNav = bare ? null : <ListPicker className="pc-catbtn" label="탭" title="탭 선택" value={category} onChange={toCat} options={cats.map(c => ({ value: c, label: c }))}><span>{category}</span><ChevronDown size={16} /></ListPicker>;
  if (triple) return <TripleCompare nav={catNav} title={triple.label || triple.progs.map(p => svName(p.name)).join(' · ')} progs={triple.progs.map(p => ({ ...p, name: svName(p.name) }))} />;
  if (li >= 0 && sizesOk && tset) {
    // 처음엔 고른 프로그램대로(기본형·추가 관리(1개) = 흑자 제거, 추가 관리(2개) = 둘 다) — 사용자 '최초 비교 진입 시 165만원 상태'
    const oid = (li ? a : b)?.id;
    const tc: ToneCond = tone ?? { base: tset.base.id, lentigo: true, co2: oid === tset.plus2?.id };
    return <LentigoFocus sizes={sizes} lentigoItems={sizes[0]?.items} sets={tsets} cond={focus} onCond={setFocus} tone={tc} onTone={setTone} nav={catNav} nameA={pickOf(li as 0 | 1)} nameB={pickOf((1 - li) as 0 | 1)} />;
  }
  // 여드름 4주 ↔ 6주일 때만 전용 화면 '치료 구성 및 비용 비교'(2026-12-18 사용자 문서·그림) — 4주는 늘 왼쪽, 6주 ↔ 8주 등은 예전 비교 그대로
  if (acne && ((isAcne4(a) && isAcne6(b)) || (isAcne6(a) && isAcne4(b)))) {
    const i4 = isAcne4(a) ? 0 : 1;
    return <AcneFocus set={acne} opt={acneOpt} onOpt={setAcneOpt} nav={catNav} nameA={pickOf(i4 as 0 | 1)} nameB={pickOf((1 - i4) as 0 | 1)} />;
  }
  const withBoost = (p: Program | undefined, i: 0 | 1): Program | undefined => {
    const x = boosters.find(q => q.id === boost[i]);
    if (!p || !x) return p;
    return { ...p, price: p.price != null && x.price != null ? p.price + x.price : p.price, items: [...(p.items ?? []), ...(x.items ?? [])], desc: boostDesc(x.desc, LIFT_DEV.filter(d => (p.items ?? []).some(it => it.name.includes(d)))) || p.desc, boost: boostName(x) } as Program; // 스킨부스터를 더하면 리프팅 설명 대신 병행 설명만(2026-11-29 사용자 그림)
  };
  const pair0 = [withBoost(eff(a), 0), withBoost(eff(b), 1)] as const;
  // 재등록은 오른쪽(추천)에만 추가 시술(2026-12-11 사용자)
  const re = consult === 're';
  const adds = [re ? [] : add.listOf(0, pair0[0]), add.listOf(1, pair0[1])] as const;
  const pair = pair0.map((p, i) => (p && adds[i].length ? { ...p, items: mergeItems(p.items, adds[i]) } as Program : p)) as unknown as readonly [Program | undefined, Program | undefined];
  const rows0 = compareRows(view(pair[0])?.items, view(pair[1])?.items, { split: category === '흉터', keepCare: category === '색소' || category === '홍조' });
  const allRows = lmode ? [...rows0.filter(r => r.name === PICO_ROW), ...rows0.filter(r => r.name !== PICO_ROW)] : rows0; // 흑자 비교는 PICO 532 줄을 맨 위로
  const step = (id: string, d: number) => setCounts(() => { const n = { ...cnt, [id]: Math.max(0, (cnt[id] ?? 0) + d) }; return lentigoCount(n) ? n : cnt; });
  // 흑자 비교 제목: 이름 + 작은 줄(카드 = 'PICO 532 · 흑자 N개' / 'PICO 532 흑자 제거 추가', 표 머리 = '선택한 흑자 N개' / 'PICO 532 추가')
  const addN = (p?: Program) => { const m = p?.name.match(/추가 관리\((\d+)개\)/); return m ? Number(m[1]) : 0; };
  const title = (p?: Program, card = false) => {
    if (p?.id === LENTIGO_ID) return (card ? <>{p.name}</> : <>{p.name}<small className="pc-sub">선택한 흑자 {lentigoCount(cnt)}개</small></>);
    const n = lmode ? addN(p) : 0;
    if (n) return <>{nameParts(p!.name.replace(/\s+추가 관리.*$/, ''))}<small className="pc-sub">{card ? `PICO 532 흑자 제거${n > 1 ? ` ${n}개` : ''} 추가` : `PICO 532${n > 1 ? ` ${n}개` : ''} 추가`}</small></>;
    const bn = (p as (Program & { boost?: string }) | undefined)?.boost;
    return bn && !card ? <>{nameView(p?.name)}<small className="pc-sub">+ {bn}</small></> : nameView(p?.name);
  };
  const lt = lentigoTotal(sizes, cnt); // 정상 총액 · 할인율 · 할인 금액 · 최종(5개 이상은 null)
  // 총액 차이 = 두 최종 금액(둘 다 부가세 포함 등록 금액 기준), 흑자 할인 기준이 없으면(5개 이상) 숨김
  // 금액 = 기본 + 스킨부스터 + 추가 시술 — 재등록은 오른쪽(추천)에만 5%, 필러·보톡스·제모·이벤트·선결제 탭과 리프팅 고객·병행 고객가는 할인 몫에서 뺌(중복 할인 없음, addOns.priceOf)
  const priced = ([0, 1] as const).map(i => { const p = pair0[i], bx = boosters.find(q => q.id === boost[i]); const parts: Part[] = [partOf(p ? { ...p, price: p.price != null && bx?.price != null ? p.price - bx.price : p.price } : p), ...(bx ? [partOf(bx, true)] : []), ...adds[i].map(x => partOf(x, x.joint))]; return priceOf(parts, (i && re ? { kind: 're' } : { kind: 'none' }) as Rule); });
  const reOn = !!priced[1].discounted;
  const shown = [priced[0].final, priced[1].final];
  const jointOf = (i: 0 | 1) => adds[i].some(x => x.joint);
  const gap = lmode && shown[0] != null && shown[1] != null ? Math.abs(shown[0] - shown[1]) : null;
  // PICO 532 줄: 흑자 쪽 'N개' 아래 'N회', 토닝 쪽 '얼굴 전체' 아래 '추가 금액 반영'
  const pq = picoQty(sizes);
  const fixPico = (c: Cell | null, p?: Program) => (!c ? c : p?.id === LENTIGO_ID ? { count: pq != null ? `${pq}회` : c.count, subs: [`(${lentigoCount(cnt)}개)`] } : { count: `${addN(p) || 1}회`, subs: [`(${c.count})`] });
  const allRows2 = lmode ? allRows.map(r => (r.name === PICO_ROW ? { ...r, a: fixPico(r.a, pair[0]), b: fixPico(r.b, pair[1]) } : r)) : allRows;
  const allRows3 = category === '리프팅' ? includeOnly(allRows2) : allRows2;
  const rows = diffRows(allRows3); // 늘 차이 나는 줄만(2026-12-10 사용자 — '차이만 보기' 없앰)
  const eng = CAT_EN[category];
  // 비용 비교 페이지(bare, 2026-12-25 사용자 그림 '간단한 차이점만'): 두 카드(이름·금액)와 시술 구성 차이만 — 위 줄(첫 등록·재등록)·제목·아래 프로그램 설명은 안 보임
  return <div className="pc-wrap">
    <div className={`pcz pcz-evx${bare ? ' is-bare' : ''}`}>
      {bare ? null : <><div className="pcz-top">
        <ListPicker className="pc-catbtn" label="탭" title="탭 선택" value={category} onChange={toCat} options={cats.map(c => ({ value: c, label: c }))}><span>{category}</span><ChevronDown size={16} /></ListPicker>
        <div className="pcz-consult" role="group" aria-label="상담 유형">{([['first', '첫 등록'], ['re', '재등록']] as const).map(([k, t]) => <button key={k} type="button" aria-pressed={consult === k} className={consult === k ? 'is-on' : undefined} onClick={() => setConsult(k)}>{t}</button>)}</div>
      </div>
      <header className="pcz-title">{eng && <small>{eng} PROGRAM</small>}<h3><i />{category} 프로그램 {re ? '연계' : '비교'}<i /></h3></header></>}
      <div className="pcz-two has-arrow">
        {pair.map((p, i) => <Fragment key={i}>{i ? <span className="pcz-arrow" aria-hidden="true">{re ? <ArrowRight size={30} strokeWidth={2.2} /> : <ArrowLeftRight size={30} strokeWidth={2.2} />}</span> : null}<div className={`pcz-card ${i ? "is-b" : "is-a"}`}>
          <span className="pcz-ab">{re ? (i ? '추천' : '기존') : i ? 'B' : 'A'}</span>
          {(() => { const plain = p && p.id !== LENTIGO_ID && !(lmode && addN(p)); const [nm, doc] = plain ? docSplit(p!.name) : ['', '']; return <div className="pcz-namebox"><ProgramPicker label={`프로그램 ${i + 1}`} value={sel[i]} onChange={v => choose(i as 0 | 1, v)} show={svName} options={pickOpts(category, i ? listB : listA)} adds={re && !i ? undefined : add.picker(i as 0 | 1, pair0[i])} extra={boosters.length ? boostExtra(boosters, boost[i], v => setBoost(o => { const n: [string, string] = [o[0], o[1]]; n[i] = v; return n; })) : undefined}><b>{plain ? nameView(nm) : title(p, true)}</b></ProgramPicker>
          {doc ? <small className="pcz-doc">{doc}</small> : null}
          {(p as (Program & { boost?: string }) | undefined)?.boost ? <small className="pcz-boostname">+ {(p as Program & { boost?: string }).boost}</small> : null}
          {addNames(adds[i])}</div>; })()}
          {p?.id === LENTIGO_ID ? <div className="pcz-note">
            {lt.off ? <span>할인 {Math.round((lt.rate ?? 0) * 100)}% −{won(lt.off)}</span> : null}
            <button type="button" className="pcz-set" aria-expanded={setting} onClick={() => setSetting(v => !v)}>개수·크기 설정</button>
          </div> : null}
          <div className="pcz-price">{p?.id === LENTIGO_ID && lt.final == null ? <strong className="is-check">할인 기준 확인 필요</strong> : <>
            {reOn ? <span className={i ? 'pcz-re' : 'pcz-re is-ghost'} aria-hidden={!i}><s>{won(priced[1].full)}</s><em>재등록 할인 {RE_RATE}%</em></span> : null}
            <strong>{won(shown[i])}</strong><small>{jointOf(i as 0 | 1) ? '리프팅 병행 고객가 · ' : ''}부가세 포함</small></>}</div>
        </div></Fragment>)}
      </div>
      {lmode && setting && <section className="pcz-box pcz-cnt">
        <div className="pcz-head"><h4>크기별 흑자 개수</h4><button type="button" className="pcz-done" onClick={() => setSetting(false)}>완료</button></div>
        {sizes.map(z => <div key={z.id} className="pcz-cnt-row">
          <span>{z.size}</span><em>{won(z.price)}</em>
          <button type="button" aria-label={`${z.size} 빼기`} onClick={() => step(z.id, -1)}><Minus size={15} /></button>
          <b>{cnt[z.id] ?? 0}</b>
          <button type="button" aria-label={`${z.size} 더하기`} onClick={() => step(z.id, 1)}><Plus size={15} /></button></div>)}
        <p className="pcz-cnt-sum">전체 {lt.n}개 · {lt.rate == null ? '할인 기준 확인 필요' : lt.rate ? `할인 ${Math.round(lt.rate * 100)}%` : '할인 없음'}</p>
      </section>}
      {gap != null && <p className="pcz-gap">{gap ? <><b>{won(gap)}</b> 추가 수납</> : '추가 수납 없음'}</p>}
      {/* 구성이 없는 프로그램끼리(보톡스: 제품 차이 설명만, 2026-11-27 사용자)는 시술 구성 상자를 안 보임 */}
      {/* 제모 탭도 시술 구성 상자 없음(2026-11-29 사용자 '제모도 구성 안 보여줘도 될 듯' — 카드 이름·가격만) */}
      {/* 구성 생략(보톡스·필러·제모·스킨보톡스)이나 차이가 하나도 없으면 상자 전체를 숨김, 안내 문구 없음(2026-12-10 사용자) */}
      {category !== '제모' && !skipComp(a) && !skipComp(b) && rows.length && (pair[0]?.items?.length || pair[1]?.items?.length) ? <section className="pcz-box">
        <div className="pcz-head"><h4>시술 구성</h4></div>
        <SideCols rows={rows} mode={consult} heads={re ? ['기존 프로그램', '추천 프로그램'] : ['PROGRAM A', 'PROGRAM B']} nameOf={r => (lmode && r.name === PICO_ROW ? `${r.name} (흑자 제거)` : r.name)} />
      </section> : null}
      {add.panelView(i => (re ? '추천 프로그램' : `PROGRAM ${i ? 'B' : 'A'}`), i => pair0[i])}
      {!bare && pair.some(p => p?.desc) && <section className="pcz-box pcz-desc pcz-desc2">
        {pair.map((p, i) => <div key={i} className={i ? "is-b" : "is-a"}><h5>{re ? (i ? '추천 프로그램' : '기존 프로그램') : `PROGRAM ${i ? 'B' : 'A'}`}</h5>{p?.desc ? descView(p.desc, noItems) : <p className="is-empty">—</p>}</div>)}
      </section>}
    </div>
  </div>;
}
// 시술 구성 좌우 두 칸(2026-11-29 사용자 그림 '구성 수정해줘' — 모든 비교, 앞의 'A 횟수 | 시술 항목 | B 횟수' 세 칸 표 대체): 칸마다 그 프로그램에 있는 줄만 '이름 ……… 횟수', 작은 줄(+ 추가 시술·서비스·부분 등)은 이름 아래 회색.
// 줄 순서·관리 맨 아래·차이만 보기(같은 줄 숨김)는 compareRows 결과 그대로
// 시술 이름 속 '·'가 든 괄호('CO₂ 제거 (점 포함 · 편평사마귀 · 비립종) + 흑자 PICO')는 그 시술 바로 뒤에 작은 회색 글씨(2026-12-02 사용자 '작게, 해당 내용만')
const smallParen = (n: string) => n.split(/(\([^()]*·[^()]*\))/).map((t, i) => (i % 2 ? <small key={i} className="pcs-note">{t}</small> : t));
// 2026-12-10 사용자: 같은 시술·관리는 좌우 같은 줄, 한쪽에만 있으면 반대쪽 '—', 강조색은 모든 비교에서 같은 빨강(marksOf — 재등록은 오른쪽만)
function SideCols({ rows, heads, nameOf = r => r.name, mode = 'first' }: { rows: CompareRow[]; heads: [string, string]; nameOf?: (r: CompareRow) => string; mode?: Consult }) {
  const hl = (on: boolean) => (on ? 'pcs-hl' : undefined);
  return <div className="pcs pcs-grid">
    <div className="pcs-side">{heads[0]}</div><div className="pcs-side">{heads[1]}</div>
    {rows.map((r, j) => (['a', 'b'] as const).map(k => { const c = r[k], m = marksOf(r, k, mode); return <div key={`${j}${k}`} className={`pcs-row pcs-${k}${c ? '' : ' is-none'}`}>
      {c && m ? <><span><span className={hl(m.name)}>{smallParen(nameOf(r))}</span>{c.add ? <span className={hl(m.add)}>{` + ${c.add}`}</span> : null}{c.subs.map((t, q) => <small key={q} className={hl(m.subs[q])}>{t}</small>)}</span><b className={hl(m.count)}>{c.count}</b></> : <span>—</span>}
    </div>; }))}
  </div>;
}
// 이벤트 비교(2026-11-28 사용자 문서 · 그림): '이벤트' 탭을 고르면 왼쪽 이벤트 상품(등록 가격·구성·옵션 그대로) | 오른쪽 전체 프로그램 + 300·400·500만원권 할인 가격
// 두 쪽은 따로 — 권종만 바꾸면 가격만, 상품을 바꾸면 구성표도. 할인율·할인 금액·계산식은 화면에 안 보임. 계산은 eventCompare.ts
function EventCompare({ programs, lines, onData, cats, onCat }: { programs: Program[]; lines: ProgramLine[]; onData: (d: ProgramData) => void; cats: string[]; onCat: (c: string) => void }) {
  const live = useMemo(() => liveEvents(programs, lines), [programs, lines]); // 숨긴 달은 사용자가 [숨기기]로만(자료는 그대로)
  const [month, setMonth] = useState(''); const [busy, setBusy] = useState(false);
  const mon = [...live.months, ...live.hidden].includes(month) ? month : live.months[live.months.length - 1] ?? '';
  const monLine = lines.find(l => l.category === EVENT_CAT && l.name === mon);
  const isHidden = live.hidden.includes(mon);
  const toggleHide = async () => {
    if (!mon || busy) return;
    setBusy(true);
    try {
      onData(await sendPrograms({ action: 'save-line', id: monLine?.id, category: EVENT_CAT, name: mon, feature: monLine?.feature ?? '', fit: isHidden ? '' : HIDDEN }));
      if (!isHidden) setMonth('');
    } catch (e) { void askConfirm({ title: (e as Error).message, ok: '확인' }); } finally { setBusy(false); }
  };
  const groups = useMemo(() => eventGroups(live.list.filter(p => (p.line ?? '') === mon)), [live, mon]);
  const subs = Array.from(new Set(groups.map(x => x.sub)));
  const others = useMemo(() => programs.filter(p => p.category !== EVENT_CAT && !(p.category === '리프팅' && BOOST.test(p.name))), [programs]);
  // 오른쪽이 리프팅이면 스킨부스터 더하기(2026-11-29 사용자 '여기에는 어떻게 스킨부스터 추가해') — 권종 할인은 리프팅 금액에만, 스킨부스터는 등록 금액(리프팅 고객가) 그대로 더함
  const boosters = useMemo(() => programs.filter(p => p.category === '리프팅' && BOOST.test(p.name)), [programs]);
  const [bst, setBst] = useState('');
  // 오른쪽에서도 이벤트를 고를 수 있게(2026-12-10 사용자 '이벤트 비교 + 이벤트 비교') — 보이는 달의 이벤트만, 선결제권 할인 제외 그대로
  const rightList = useMemo(() => [...others, ...live.list.filter(p => live.months.includes(p.line ?? ''))], [others, live]);
  const otherCats = Array.from(new Set(rightList.map(p => p.category)));
  const [ev, setEv] = useState(''); const [opt, setOpt] = useState(0);
  const [pid, setPid] = useState(''); const [tier, setTier] = useState<PrepaidTier | 0>(300); // 0 = 정가(2026-11-28 사용자 시안 2 — 할인 없는 일반 가격)
  const add = useAdds(programs);
  const g = groups.find(x => x.base === ev) ?? groups[0];
  const o = g?.options[opt] ?? g?.options[0];
  const a = o?.program, b0 = rightList.find(p => p.id === pid) ?? others[0];
  const bx = b0?.category === '리프팅' ? boosters.find(q => q.id === bst) : undefined;
  // 추가 시술(2026-12-11): 왼쪽 이벤트는 등록 금액 그대로 더함, 오른쪽은 선결제권 할인을 할인되는 몫에만 한 번(스킨부스터·병행 고객가·이벤트 등은 정가)
  const addA = add.listOf(0, a), addB = add.listOf(1, b0);
  const b = b0 && (bx || addB.length) ? { ...b0, items: mergeItems([...(b0.items ?? []), ...(bx?.items ?? [])], addB) } as Program : b0;
  const aView = a && addA.length ? { ...a, items: mergeItems(a.items, addA) } as Program : a;
  const aPr = priceOf([partOf(a), ...addA.map(x => partOf(x, x.joint))], { kind: 'none' });
  const bPr = priceOf([partOf(b0), ...(bx ? [partOf(bx, true)] : []), ...addB.map(x => partOf(x, x.joint))], { kind: 'tier', tier });
  const bOff = !!tier && !bPr.discounted;
  const bPrice = bPr.final, bList = bPr.full;
  const base0 = g?.options[0]?.program.price ?? null;
  const optText = (x: { label: string; program: Program }, k: number) => `${x.label || '기본'}${k === 0 ? (g!.options.some(y => y.program.price !== base0) ? ' · 기본' : '') : x.program.price != null && base0 != null && x.program.price !== base0 ? ` · ${x.program.price > base0 ? '+' : '−'}${won(Math.abs(x.program.price - base0))}` : ''}`;
  const rows0 = compareRows(aView?.items, b?.items).map(r => ({ ...r, a: r.a && { ...r.a, subs: r.a.subs.filter(t => t !== '(단독)') }, b: r.b && { ...r.b, subs: r.b.subs.filter(t => t !== '(단독)') } })); // 이벤트 비교는 '단독' 글자 없이(2026-11-28 사용자)
  const allRows = b?.category === '리프팅' ? includeOnly(rows0) : rows0; // 리프팅과 비교할 때 LDM 트리플·스킨보톡스·스킨부스터는 '포함'
  const rows = diffRows(allRows);
  return <div className="pc-wrap">
    <div className="pcz pcz-ev pcz-evx">
      <div className="pcz-top">
        <ListPicker className="pc-catbtn" label="탭" title="탭 선택" value={EVENT_CAT} onChange={onCat} options={cats.map(c => ({ value: c, label: c }))}><span>{EVENT_CAT}</span><ChevronDown size={16} /></ListPicker>
        {mon || live.hidden.length ? <ListPicker className="pc-catbtn" label="달" title="달 선택" value={mon} onChange={v => { setMonth(v); setEv(''); setOpt(0); }} options={[...live.months.map(m => ({ value: m, label: m || '이벤트' })), ...live.hidden.map(m => ({ value: m, label: m, group: '숨긴 달' }))]}><span>{mon || '—'}</span><ChevronDown size={16} /></ListPicker> : null}
        {mon ? <button type="button" className="pcz-hide" disabled={busy} onClick={() => void toggleHide()}>{isHidden ? '보이기' : '숨기기'}</button> : null}
      </div>
      <header className="pcz-title"><small>EVENT PROGRAM</small><h3><i />이벤트 프로그램 비교<i /></h3></header>
      {!groups.length ? <div className="pb-empty">기록 없음</div> : <>
      <div className="pcz-two has-arrow">
        <div className="pcz-card is-a">
          <span className="pcz-kind">{mon || '이벤트'}</span>
          <div className="pcz-namebox"><ProgramPicker label="이벤트" value={g?.base ?? ''} onChange={v => { setEv(v); setOpt(0); }} adds={add.picker(0, a)} options={subs.flatMap(sb => groups.filter(x => x.sub === sb).map(x => ({ id: x.base, name: x.base, cat: sb })))}><b>{nameView(docSplit(g?.base)[0])}</b></ProgramPicker>
          {docSplit(g?.base)[1] ? <small className="pcz-doc">{docSplit(g?.base)[1]}</small> : null}{addNames(addA)}</div>
          {g && g.options.length > 1 ? <ListPicker className="pcz-opt" anchor=".pcz-card" label="이벤트 옵션" title="옵션 선택" value={String(g.options.indexOf(o!))} onChange={v => setOpt(Number(v))} options={g.options.map((x, k) => ({ value: String(k), label: optText(x, k) }))}><span>{optText(o!, g.options.indexOf(o!))}</span><ChevronDown size={16} /></ListPicker> : null}
          <div className="pcz-price"><strong>{won(aPr.final)}</strong><small>{addA.some(x => x.joint) ? '리프팅 병행 고객가 · ' : ''}부가세 포함</small></div>
        </div>
        <span className="pcz-arrow" aria-hidden="true"><ArrowLeftRight size={30} strokeWidth={2.2} /></span>
        <div className="pcz-card is-b">
          <span className="pcz-kind">선결제권 · 전체 프로그램</span>
          <div className="pcz-namebox"><ProgramPicker label="프로그램" value={b0?.id ?? ''} onChange={setPid} show={svName} adds={add.picker(1, b0)} options={otherCats.flatMap(c => rightList.filter(p => p.category === c).map(p => ({ id: p.id, name: p.name, cat: c })))} extra={boosters.length ? boostExtra(boosters, bst, setBst, c => c === '리프팅') : undefined}><b>{nameView(docSplit(b0?.name)[0])}</b></ProgramPicker>
          {docSplit(b0?.name)[1] ? <small className="pcz-doc">{docSplit(b0?.name)[1]}</small> : null}
          {bx ? <small className="pcz-boostname">+ {boostName(bx)}</small> : null}{addNames(addB)}</div>
          <div className="pcz-tiers" role="group" aria-label="선결제권">{([0, ...TIERS] as (PrepaidTier | 0)[]).map(t => <button key={t} type="button" aria-pressed={tier === t} className={tier === t ? 'is-on' : undefined} onClick={() => setTier(t)}>{t ? `${t}만` : '정가'}</button>)}</div>
          <div className="pcz-price"><strong>{won(bPrice)}</strong><small>{bOff ? '선결제권 할인 제외 · ' : tier && bList != null ? `정가 ${won(bList)} · ` : ''}부가세 포함</small></div>
        </div>
      </div>
      {!skipComp(a) && !skipComp(b0) && rows.length && (aView?.items?.length || b?.items?.length) ? <section className="pcz-box">
        <div className="pcz-head"><h4>시술 구성</h4></div>
        <SideCols rows={rows} heads={['이벤트', tier ? `${tier}만원권` : '정가']} />
      </section> : null}
      {add.panelView(i => (i ? '선결제권 · 전체 프로그램' : '이벤트'), i => (i ? b0 : a))}
      </>}
    </div>
  </div>;
}
// 선결제 비교(2026-11-28 사용자 그림 '선결제 비교 탭 추가'): 왼쪽 '전체 프로그램' 정가 | 오른쪽 '선결제권' 300·400·500만원권 할인 — 시술 구성 표 없음
function PrepaidCompare({ programs, cats, onCat }: { programs: Program[]; cats: string[]; onCat: (c: string) => void }) {
  const list = useMemo(() => programs.filter(p => p.category !== EVENT_CAT), [programs]);
  const groups = Array.from(new Set(list.map(p => p.category)));
  const [pick, setPick] = useState<[string, string]>(['', '']); const [tier, setTier] = useState<PrepaidTier>(300);
  const a = list.find(p => p.id === pick[0]) ?? list[0];
  const b = list.find(p => p.id === pick[1]) ?? a; // 처음엔 오른쪽도 같은 프로그램
  const popts = groups.flatMap(c => list.filter(p => p.category === c).map(p => ({ id: p.id, name: p.name, cat: c })));
  const add = useAdds(programs);
  const addA = add.listOf(0, a), addB = add.listOf(1, b);
  const aPr = priceOf([partOf(a), ...addA.map(x => partOf(x, x.joint))], { kind: 'none' });
  const bPr = priceOf([partOf(b), ...addB.map(x => partOf(x, x.joint))], { kind: 'tier', tier });
  return <div className="pc-wrap">
    <div className="pcz pcz-ev pcz-evx">
      <div className="pcz-top">
        <ListPicker className="pc-catbtn" label="탭" title="탭 선택" value={PREPAID_CAT} onChange={onCat} options={cats.map(c => ({ value: c, label: c }))}><span>{PREPAID_CAT}</span><ChevronDown size={16} /></ListPicker>
      </div>
      <header className="pcz-title"><small>PREPAID</small><h3><i />선결제권 비교<i /></h3></header>
      {!list.length ? <div className="pb-empty">기록 없음</div> : <div className="pcz-two">
        <div className="pcz-card is-a">
          <span className="pcz-kind">전체 프로그램</span>
          <div className="pcz-namebox"><ProgramPicker label="프로그램 1" value={a?.id ?? ''} onChange={v => setPick(p => [v, p[1]])} show={svName} adds={add.picker(0, a)} options={popts}><b>{nameView(docSplit(a?.name)[0])}</b></ProgramPicker>
          {docSplit(a?.name)[1] ? <small className="pcz-doc">{docSplit(a?.name)[1]}</small> : null}{addNames(addA)}</div>
          <div className="pcz-price"><strong>{won(aPr.final)}</strong><small>부가세 포함</small></div>
        </div>
        <div className="pcz-card is-b">
          <span className="pcz-kind">선결제권</span>
          <div className="pcz-namebox"><ProgramPicker label="프로그램 2" value={b?.id ?? ''} onChange={v => setPick(p => [p[0] || (a?.id ?? ''), v])} show={svName} adds={add.picker(1, b)} options={popts}><b>{nameView(docSplit(b?.name)[0])}</b></ProgramPicker>
          {docSplit(b?.name)[1] ? <small className="pcz-doc">{docSplit(b?.name)[1]}</small> : null}{addNames(addB)}</div>
          <div className="pcz-tiers" role="group" aria-label="선결제권">{TIERS.map(t => <button key={t} type="button" aria-pressed={tier === t} className={tier === t ? 'is-on' : undefined} onClick={() => setTier(t)}>{t}만</button>)}</div>
          <div className="pcz-price"><strong>{won(bPr.final)}</strong><small>{bPr.discounted ? '' : '선결제권 할인 제외 · '}부가세 포함</small></div>
        </div>
        <div className="pcz-pre-note" />
        <div className="pcz-pre-note"><b>{tier}만원 선결제 시</b> : {won(bPr.final)} ({bPr.discounted ? `${prepaidDiscountRates[tier]}% 할인` : '할인 제외'})</div>
      </div>}
      {add.panelView(i => (i ? '선결제권' : '전체 프로그램'), i => (i ? b : a))}
    </div>
  </div>;
}
// 설명은 원문 그대로, 문장마다 문단으로 나눔(2026-11-26 밤 사용자 그림)
// 줄바꿈도 문단으로(2026-11-27 사용자 보톡스 설명 — 줄마다 그대로)
const sentences = (t: string) => t.split(/\n+|(?<=[.。])\s+/).map(x => x.trim()).filter(Boolean);
// 빈 줄로 나눈 묶음은 묶음끼리만 띄우고 묶음 안 줄은 붙여서(2026-11-27 사용자 그림 — 보톡스 설명 두 줄씩)
// '▸ 제목'으로 시작하는 묶음은 눌러서 펼쳐 보는 칸(2026-11-28 사용자 '수입 필러를 권유하는 이유 펼쳐 볼 수 있게' · '환자 눈에 대놓고 보이면 안 돼' → 제목 글자 없이 작은 연회색 점 세 개만, 펼쳐도 제목 없이 내용만), 형광펜은 펼침 칸 말고 마지막 묶음에
const MORE = /^\s*▸\s*/;
const descView = (t: string, under = false) => {
  if (!/\n/.test(t)) return sentences(t).map((x, k) => <p key={k}>{x}</p>);
  const gs = t.split(/\n\s*\n/), plain = gs.map((g, k) => (MORE.test(g) ? -1 : k)).filter(k => k >= 0);
  const last = plain.length > 1 ? plain[plain.length - 1] : -1;
  return gs.map((g, k) => {
    if (MORE.test(g)) { const [head, ...rest] = g.replace(MORE, '').split('\n'); return <details key={k} className="pcz-more"><summary aria-label={head.trim()} title="" /><div className="pcz-dg">{sentences(rest.join('\n')).map((x, j) => <p key={j}><span>{x}</span></p>)}</div></details>; }
    return <div key={k} className={under && k === last ? 'pcz-dg is-u' : 'pcz-dg'}>{sentences(g).map((x, j) => <p key={j}><span>{x}</span></p>)}</div>;
  });
};
// 편집 목록의 횟수 글자(숫자면 N회, 아니면 적은 글자) — 2026-11-27 빠져서 [편집]이 흰 화면이 되던 것 되살림
// 이름은 '+ 시술'·'(대표 원장님)' 묶음 사이에서만 줄바꿈(2026-11-27 사용자 '문장 띄어쓰기' — '(대표 / 원장님)'처럼 끊기지 않게)
// '추가 관리'·흑자 크기 '(1cm 이하)'는 이름 아래 작은 연회색 줄로(2026-11-27 사용자 — 오른쪽 제목이 길어지지 않게)
// 이름의 S.V·S/V는 '서비스'로, 끝 괄호에 서비스가 들면 이름 아래 작은 줄로(2026-11-28 사용자 'S/V·S.V·서비스 → 서비스 통일 · 글씨 줄이기')
export const svName = (n: string) => n.replace(/\bS\s?[./]\s?V\b\.?/g, '서비스');
const nameView = (n?: string) => { if (!n) return null; n = svName(n); const m = n.match(/^(.+?)\s+(추가 관리.*|\([^()]*\dcm[^()]*\)|\([^()]*서비스[^()]*\))$/); return m ? <>{nameParts(m[1])}<small className="pc-sub">{m[2]}</small></> : nameParts(n); };
const nameParts = (n?: string) => (n ? n.split(/\s+(?=\+\s|\()/).map((t, k) => <Fragment key={k}>{k ? ' ' : ''}<span className="pc-nw">{t}</span></Fragment>) : null);
const itemText = (i: { qty: number | null; label?: string }) => (i.qty != null ? `${i.qty}회` : i.label || '포함');
// 고르기 팝업 맨 위 묶음을 라인으로 나누는 탭(2026-11-29 제모 — 신체 / 신체 패키지 / 여성 얼굴 / 남성 얼굴)
const LINE_GROUP = new Set(['제모']);
// 제모는 남성 / 여성 / 신체 세 묶음(2026-11-29 사용자 '남,녀,신체로 나눠줘'): 라인 이름에 남성·여성이 들면 그쪽, 나머지(신체·신체 패키지)는 신체
const SEX_GROUPS = ['남성', '여성', '신체'];
const sexGroup = (line: string) => line.includes('남성') ? '남성' : line.includes('여성') ? '여성' : '신체';
function pickOpts(category: string, list: { id: string; name: string; line?: string | null }[]) {
  // 여드름은 여드름 프로그램 / 추가 프로그램 두 묶음만(2026-11-29 사용자 — 이름에 ' + '(카프리 레이저 등 더한 것)가 들면 추가, 자국 지우기 8회처럼 없는 것은 여드름 프로그램), 그 안은 전체 이름 목록
  if (category === '여드름') { const g = (n: string) => n.includes(' + ') ? '추가 프로그램' : '여드름 프로그램'; return list.map((x, k) => ({ k, o: { id: x.id, name: x.name, cat: g(x.name), flat: true } })).sort((a, b) => (a.o.cat === b.o.cat ? 0 : a.o.cat === '여드름 프로그램' ? -1 : 1) || a.k - b.k).map(x => x.o); }
  // 색소는 스페셜 토닝 / 토닝 + LDM 트리플 / 흑자 제거 세 묶음(2026-11-29 사용자 그림 — 토닝 + 비타민 관리는 스페셜 토닝, 듀얼·트리플 토닝은 토닝 + LDM 트리플), 그 안은 전체 이름 목록
  if (category === '색소') { const G = ['스페셜 토닝', '토닝 + LDM 트리플', '흑자 제거', '그 외']; const g = (n: string) => /흑자/.test(n) ? '흑자 제거' : /스페셜 토닝|비타민/.test(n) ? '스페셜 토닝' : /LDM 트리플|듀얼 토닝|트리플 토닝/.test(n) ? '토닝 + LDM 트리플' : '그 외'; return list.map((x, k) => ({ k, o: { id: x.id, name: x.name, cat: g(x.name), flat: true } })).sort((a, b) => G.indexOf(a.o.cat) - G.indexOf(b.o.cat) || a.k - b.k).map(x => x.o); }
  if (!LINE_GROUP.has(category)) return list.map(x => ({ id: x.id, name: x.name }));
  const opts = list.map(x => ({ id: x.id, name: x.name, cat: sexGroup(x.line ?? '') }));
  return opts.map((o, k) => ({ o, k })).sort((a, b) => SEX_GROUPS.indexOf(a.o.cat) - SEX_GROUPS.indexOf(b.o.cat) || a.k - b.k).map(x => x.o);
}
const CAT_EN: Record<string, string> = { 제모: 'HAIR REMOVAL', 색소: 'PIGMENT', 홍조: 'REDNESS', 여드름: 'ACNE', 흉터: 'SCAR', 모공: 'PORE', 리프팅: 'LIFTING', 스킨부스터: 'SKIN BOOSTER', 보톡스: 'BOTOX', 필러: 'FILLER', 이벤트: 'EVENT' };

// 가격표 [편집] 아래: 고른 탭(이름 = category)의 라인 · 프로그램 자료 — 추가·수정·삭제
type Draft = { id?: string; name: string; price: string; line: string; desc: string; fit: string; items: { name: string; count: string }[] };
const toDraft = (p?: Program): Draft => ({ id: p?.id, name: p?.name ?? '', price: p?.price == null ? '' : String(p.price), line: p?.line ?? '', desc: p?.desc ?? '', fit: p?.fit ?? '', items: p?.items.length ? p.items.map(i => ({ name: i.name, count: i.qty != null ? String(i.qty) : i.label ?? '' })) : [{ name: '', count: '' }] });
type LineDraft = { id?: string; name: string; feature: string; fit: string };
export function ProgramEditor({ category, data, onChange }: { category: string; data: ProgramData; onChange: (d: ProgramData) => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lineDraft, setLineDraft] = useState<LineDraft | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const list = data.programs.filter(p => p.category === category), lines = data.lines.filter(l => l.category === category);
  const run = async (job: () => Promise<ProgramData>, done: () => void) => { setBusy(true); setError(''); try { onChange(await job()); done(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  const save = () => draft && run(() => {
    const items = draft.items.filter(i => i.name.trim()).map(i => { const n = Number(i.count.replace(/회$/, '').trim()); return i.count.trim() && Number.isFinite(n) ? { name: i.name, qty: n } : { name: i.name, qty: null, label: i.count.trim() || '포함' }; });
    return sendPrograms({ action: 'save', id: draft.id, category, name: draft.name, price: draft.price.replace(/[^\d]/g, ''), items, line: draft.line, desc: draft.desc, fit: draft.fit });
  }, () => setDraft(null));
  const saveLine = () => lineDraft && run(() => sendPrograms({ action: 'save-line', id: lineDraft.id, category, ...lineDraft }), () => setLineDraft(null));
  const remove = async (p: Program) => { if (await askConfirm({ title: '삭제하시겠습니까?', message: p.name, kind: 'delete' })) void run(() => sendPrograms({ action: 'delete', id: p.id }), () => undefined); };
  const removeLine = async (l: ProgramLine) => { if (await askConfirm({ title: '삭제하시겠습니까?', message: l.name, kind: 'delete' })) void run(() => sendPrograms({ action: 'delete-line', id: l.id }), () => undefined); };
  const setItem = (k: number, f: 'name' | 'count', v: string) => setDraft(d => d && { ...d, items: d.items.map((x, i) => (i === k ? { ...x, [f]: v } : x)) });
  const foot = (ok: boolean, close: () => void) => <footer className="kitty-dialog-actions"><button type="button" onClick={close} disabled={busy}>취소</button><button type="submit" className="kitty-primary" disabled={busy || !ok}>{busy ? <><SavingMark />저장 중…</> : '저장'}</button></footer>;
  return <section className="pc-edit">
    <h3>프로그램 비교 · {category}</h3>
    <p className="pc-edit-cap">라인</p>
    {lines.map(l => <div key={l.id} className="pc-edit-row">
      <div><b>{l.name}</b><small>{l.feature || '—'}</small></div>
      <button type="button" aria-label="수정" onClick={() => setLineDraft({ id: l.id, name: l.name, feature: l.feature, fit: l.fit })}><Pencil size={16} /></button>
      <button type="button" aria-label="삭제" onClick={() => void removeLine(l)}><Trash2 size={16} /></button>
    </div>)}
    <button type="button" className="pb-add" onClick={() => setLineDraft({ name: '', feature: '', fit: '' })}><Plus size={16} />라인 추가</button>
    <p className="pc-edit-cap">프로그램</p>
    {list.map(p => <div key={p.id} className="pc-edit-row">
      <div><b>{p.name}</b><small>{won(p.price)}{p.line ? ` · ${p.line}` : ''} · {p.items.map(i => `${i.name} ${itemText(i)}`).join(' · ') || '—'}</small></div>
      <button type="button" aria-label="수정" onClick={() => setDraft(toDraft(p))}><Pencil size={16} /></button>
      <button type="button" aria-label="삭제" onClick={() => void remove(p)}><Trash2 size={16} /></button>
    </div>)}
    <button type="button" className="pb-add" onClick={() => setDraft(toDraft())}><Plus size={16} />프로그램 추가</button>
    {error && !draft && !lineDraft && <p className="pb-msg is-error">{error}</p>}
    {lineDraft && <KittyDialog title={lineDraft.id ? '라인 수정' : '라인 추가'} onClose={() => !busy && setLineDraft(null)} busy={busy}>
      <form className="pc-form" onSubmit={e => { e.preventDefault(); void saveLine(); }}>
        <label className="kitty-field">라인 이름<input required maxLength={100} value={lineDraft.name} onChange={e => setLineDraft({ ...lineDraft, name: e.target.value })} /></label>
        <label className="kitty-field">특징<textarea className="pc-form-note" rows={3} maxLength={400} value={lineDraft.feature} onChange={e => setLineDraft({ ...lineDraft, feature: e.target.value })} /></label>
        <label className="kitty-field">맞춤 피부<textarea className="pc-form-note" rows={2} maxLength={400} value={lineDraft.fit} onChange={e => setLineDraft({ ...lineDraft, fit: e.target.value })} /></label>
        {error && <p className="kitty-error" role="alert">{error}</p>}
        {foot(!!lineDraft.name.trim(), () => setLineDraft(null))}
      </form>
    </KittyDialog>}
    {draft && <KittyDialog title={draft.id ? '프로그램 수정' : '프로그램 추가'} onClose={() => !busy && setDraft(null)} busy={busy}>
      <form className="pc-form" onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="pc-form-two">
          <label className="kitty-field">프로그램 이름<input required maxLength={100} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
          <label className="kitty-field">총금액(원)<input inputMode="numeric" value={draft.price} onChange={e => setDraft({ ...draft, price: e.target.value })} placeholder="1320000" /></label>
        </div>
        <label className="kitty-field">라인<select value={draft.line} onChange={e => setDraft({ ...draft, line: e.target.value })}><option value="">—</option>{lines.map(l => <option key={l.id} value={l.name}>{l.name}</option>)}{draft.line && !lines.some(l => l.name === draft.line) && <option value={draft.line}>{draft.line}</option>}</select></label>
        <div className="pc-form-items"><span>시술 · 횟수</span>
          {draft.items.map((it, k) => <div key={k} className="pc-form-item">
            <input value={it.name} aria-label="시술" placeholder="시술" onChange={e => setItem(k, 'name', e.target.value)} />
            <input value={it.count} aria-label="횟수" placeholder="5" onChange={e => setItem(k, 'count', e.target.value)} />
            <button type="button" aria-label="줄 빼기" onClick={() => setDraft({ ...draft, items: draft.items.filter((_, i) => i !== k) })}><X size={14} /></button>
          </div>)}
          <button type="button" className="pc-form-add" onClick={() => setDraft({ ...draft, items: [...draft.items, { name: '', count: '' }] })}><Plus size={14} />줄 추가</button>
        </div>
        <label className="kitty-field">프로그램 특징<textarea className="pc-form-note" rows={3} maxLength={400} value={draft.desc} onChange={e => setDraft({ ...draft, desc: e.target.value })} /></label>
        {error && <p className="kitty-error" role="alert">{error}</p>}
        {foot(!!draft.name.trim(), () => setDraft(null))}
      </form>
    </KittyDialog>}
  </section>;
}
