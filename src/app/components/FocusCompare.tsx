import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import { diffText, focusCalc, focusCounts, manText, rateText, sizeShort, toneAdds, tonePrice, visitSum, type FocusCond, type LItem, type LSize, type ToneCond, type ToneSet } from '../lentigoCompare';
import { acneCounts, acneFinal, type AcneOpt, type AcneSet } from '../acneFocus';

// 전용 비교 화면 두 개가 같은 틀을 씀(2026-12-18 사용자 문서·그림): 제목 + [조건 변경] → 한 장의 3열 표(맨 위 금액 띠 · 비교 줄 · 아래 한 줄),
// 조건 변경 창은 가운데 흰 창 — 고친 값은 [적용하기]를 눌러야 비교표에 들어감(취소·×·바깥·Esc는 버림).
// ① 흑자 집중 치료 ↔ 스페셜 토닝 + 흑자 제거 '치료 범위 및 비용 비교'  ② 여드름 4주 ↔ 6주 '치료 구성 및 비용 비교'
// 금액은 모두 등록된 price_programs 값만 쓴다.

// 'N만원' — 숫자와 단위를 따로(단위는 작고 가볍게, 한 줄)
export const man = (won: number) => (won / 10000).toLocaleString('ko-KR', { maximumFractionDigits: 4 });
const Won = ({ v }: { v: number | null }) => (v == null ? <span className="lf-won is-none">—</span> : <span className="lf-won"><b>{man(v)}</b><small>만원</small></span>);
const pct = (r: number) => `${r.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}%`;
type Side = { name: ReactNode; won: number | null; note?: ReactNode; onTap?: () => void };

function FocusShell({ nav, title, onCond, labSub, a, b, rows, foot, dense, children }: {
  nav: ReactNode; title: string; onCond: () => void; labSub: string; a: Side; b: Side; rows: [string, ReactNode, ReactNode][]; foot: ReactNode; dense?: boolean; children?: ReactNode;
}) {
  return <div className="pc-wrap">
    <div className="lf">
      <div className="lf-nav">{nav}</div>
      <header className="lf-top">
        <h3>{title}</h3>
        <button type="button" className="lf-cond" onClick={onCond}><SlidersHorizontal size={20} strokeWidth={1.6} /><span>조건 변경</span></button>
      </header>
      <div className="lf-band lf-cols">
        <div className="lf-lab"><b>치료 금액</b><small>{labSub}</small></div>
        {[a, b].map((s, i) => <div key={i} className="lf-prog">{s.name}{s.onTap ? <button type="button" className="lf-wonbtn" onClick={s.onTap}><Won v={s.won} /></button> : <Won v={s.won} />}{s.note ? <small className="lf-off">{s.note}</small> : null}</div>)}
      </div>
      <div className={dense ? 'lf-rows is-dense' : 'lf-rows'}>
        {rows.map(([k, x, y]) => <div key={k} className="lf-row lf-cols">
          <span className="lf-k">{k}</span>
          <span className={x == null ? 'lf-v is-none' : 'lf-v'}>{x ?? '—'}</span>
          <span className={y == null ? 'lf-v is-none' : 'lf-v'}>{y ?? '—'}</span>
        </div>)}
      </div>
      {foot ? <p className="lf-foot">{foot}</p> : null}
    </div>
    {children}
  </div>;
}

// 아이패드 키패드가 열리면 보이는 칸(visualViewport)에 맞춰 창을 올림 — 입력칸·적용하기가 가려지지 않게
function PopShell({ sub, onClose, sumLabel, sum, onApply, children }: { sub: ReactNode; onClose: () => void; sumLabel: string; sum: number | null; onApply: () => void; children: ReactNode }) {
  const [vv, setVv] = useState<{ top: number; h: number } | null>(null);
  useEffect(() => {
    const v = window.visualViewport;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    if (!v) return () => window.removeEventListener('keydown', key);
    const fit = () => setVv({ top: v.offsetTop, h: v.height });
    fit(); v.addEventListener('resize', fit); v.addEventListener('scroll', fit);
    return () => { window.removeEventListener('keydown', key); v.removeEventListener('resize', fit); v.removeEventListener('scroll', fit); };
  }, []);
  return createPortal(<div className="lf-scrim" style={vv ? { top: vv.top, height: vv.h, bottom: 'auto' } : undefined} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="lf-pop" role="dialog" aria-modal="true" aria-label="조건 변경">
      <div className="lf-pop-head">
        <div><h4>조건 변경</h4>{typeof sub === 'string' ? <small>{sub}</small> : sub}</div>
        <button type="button" className="lf-x" aria-label="닫기" onClick={onClose}><X size={26} strokeWidth={1.5} /></button>
      </div>
      {children}
      <div className="lf-sum"><span>{sumLabel}</span><Won v={sum} /></div>
      <div className="lf-btns">
        <button type="button" className="lf-cancel" onClick={onClose}>취소</button>
        <button type="button" className="lf-apply" onClick={onApply}>적용하기</button>
      </div>
    </div>
  </div>, document.body);
}

type Common = { nav: ReactNode; nameA: (children: ReactNode) => ReactNode; nameB: (children: ReactNode) => ReactNode };

// ① 흑자 집중 치료 ↔ 스페셜 토닝 3·4(+ 흑자 제거 · 얼굴 전체 CO₂ 제거) — 2026-12-18 밤 사용자 문서 v2
// 조건 변경 창 하나에 탭 두 개(흑자 집중 치료 | 스페셜 토닝), 두 쪽 조건은 따로 — [적용하기]를 눌러야 둘 다 들어감. 가격을 눌러도 그쪽 탭으로 열림.
export function LentigoFocus({ sizes, lentigoItems, sets, cond, onCond, tone, onTone, nav, nameA, nameB }: Common & {
  sizes: LSize[]; lentigoItems?: LItem[]; sets: ToneSet[]; cond: FocusCond; onCond: (c: FocusCond) => void; tone: ToneCond; onTone: (t: ToneCond) => void;
}) {
  const [open, setOpen] = useState<0 | 1 | null>(null);
  const l = focusCalc(sizes, cond);
  const t = sets.find(x => x.base.id === tone.base) ?? sets[0];
  const tp = t ? tonePrice(t, tone) : null;
  const adds = toneAdds(tone);
  const tName = t ? (adds.length > 1 ? t.label : [t.label, ...adds].join(' + ')) : '스페셜 토닝';
  const lv = visitSum(lentigoItems), tv = visitSum(t?.base.items);
  const dot = (t?.base.items ?? []).some(i => /점 제거/.test(i.name));
  const parts = sizes.filter(z => (l.counts[z.id] ?? 0) > 0).map(z => `${sizeShort(z.size)} ${l.counts[z.id]}개`).join(' · ');
  const lnote = l.pending ? '원장님 상담 후 최종 금액이 결정됩니다.' : !l.nego && l.rate > 0 ? `정상 ${man(l.normal)}만원 · ${pct(l.rate)} 할인` : null;
  return <FocusShell nav={nav} title="치료 범위 및 비용 비교" onCond={() => setOpen(0)} labSub={l.rate > 0 || l.nego ? 'VAT 포함' : 'VAT 포함 · 할인 전 기준'}
    a={{ name: <>{nameA(<>흑자 집중 치료</>)}{adds.length > 1 ? <small className="lf-adds is-ghost" aria-hidden="true">·</small> : null}</>, won: l.final, note: lnote, onTap: () => setOpen(0) }}
    b={{ name: <>{nameB(<>{tName}</>)}{adds.length > 1 ? <small className="lf-adds">+ {adds.join(' · ')}</small> : null}</>, won: tp, note: tp == null ? null : diffText(tp, l.final, man), onTap: () => setOpen(1) }}
    rows={[
      ['치료 범위', `흑자 ${l.n}부위`, tone.lentigo ? '얼굴 전체 + 흑자' : '얼굴 전체'],
      ['총 치료 회차', lv ? `${lv}회` : null, tv ? `${tv}회` : null],
      ['흑자 제거', <>{l.n}부위{parts ? <small className="lf-sub">{parts}</small> : null}</>, tone.lentigo ? <>포함<sup>1</sup></> : null],
      ...(dot ? [['얼굴 점 제거', null, '포함'] as [string, ReactNode, ReactNode]] : []),
      ['얼굴 전체 CO₂ 제거', null, tone.co2 ? '포함' : null],
      ['얼굴 전체 색소 레이저', null, '포함'],
      ['얼굴 전체 토닝', null, '포함'],
      ['피부 관리', null, '포함'],
    ]}
    dense
    foot={tone.lentigo ? <><sup>1</sup> 흑자 포함 개수와 크기는 상담 시 확인</> : null}>
    {open != null ? <LentigoPop tab={open} sizes={sizes} cond={cond} sets={sets} tone={tone} onClose={() => setOpen(null)} onApply={(c, tc) => { onCond(c); onTone(tc); setOpen(null); }} /> : null}
  </FocusShell>;
}

function LentigoPop({ tab: tab0, sizes, cond, sets, tone, onClose, onApply }: { tab: 0 | 1; sizes: LSize[]; cond: FocusCond; sets: ToneSet[]; tone: ToneCond; onClose: () => void; onApply: (c: FocusCond, t: ToneCond) => void }) {
  const [tab, setTab] = useState(tab0);
  const [counts, setCounts] = useState<Record<string, number>>(() => focusCounts(sizes, cond));
  const [rate, setRate] = useState<string | null>(cond.rate == null ? null : String(cond.rate)); // null = 자동
  const [nego, setNego] = useState(cond.nego == null ? '' : String(cond.nego / 10000));
  const [tc, setTc] = useState<ToneCond>(tone);
  const draft: FocusCond = { counts, rate: rate == null || rate === '' ? null : Number(rate) || 0, nego: nego === '' ? null : Math.round(Number(nego) * 10000) };
  const l = focusCalc(sizes, draft);
  const t = sets.find(x => x.base.id === tc.base) ?? sets[0];
  const tp = t ? tonePrice(t, tc) : null;
  const bump = (id: string, d: number) => { setCounts(c => ({ ...c, [id]: Math.max(0, (c[id] ?? 0) + d) })); setRate(null); setNego(''); }; // 개수·크기를 바꾸면 자동 할인·협의 금액 비움
  const add1 = t && t.plus1.price != null && t.base.price != null ? t.plus1.price - t.base.price : null;
  const inp = useRef<HTMLInputElement>(null), ninp = useRef<HTMLInputElement>(null);
  const tabs = <span className="lf-tabs" role="tablist">
    {['흑자 집중 치료', '스페셜 토닝'].map((x, i) => <button key={x} type="button" role="tab" aria-selected={tab === i} className={tab === i ? 'is-on' : ''} onClick={() => setTab(i as 0 | 1)}>{x}</button>)}
  </span>;
  return <PopShell sub={tabs} onClose={onClose} sumLabel={tab ? '최종 금액' : l.nego ? '최종 금액' : '할인 적용 금액'} sum={tab ? tp : l.final} onApply={() => onApply(draft, tc)}>
    {tab === 0 ? <div className="lf-compact">
      {sizes.map(z => { const v = counts[z.id] ?? 0; return <div key={z.id} className="lf-f">
        <span>{sizeShort(z.size)}</span>
        <div className="lf-ctl lf-step">
          <button type="button" aria-label={`${sizeShort(z.size)} 하나 빼기`} disabled={v <= 0 || l.n <= 1} onClick={() => bump(z.id, -1)}><Minus size={22} strokeWidth={1.6} /></button>
          <b>{v}개</b>
          <button type="button" aria-label={`${sizeShort(z.size)} 하나 더하기`} onClick={() => bump(z.id, 1)}><Plus size={22} strokeWidth={1.6} /></button>
        </div>
      </div>; })}
      <div className="lf-f">
        <span>할인율{rate != null ? <button type="button" className="lf-auto" onClick={() => setRate(null)}>자동</button> : null}</span>
        <label className="lf-ctl lf-rate" onClick={() => inp.current?.focus()}>
          <input ref={inp} type="text" inputMode="decimal" enterKeyHint="done" aria-label="할인율" value={rate ?? String(l.auto)}
            onFocus={e => { e.target.select(); setTimeout(() => e.target.scrollIntoView({ block: 'center' }), 300); }}
            onBlur={() => { if (rate === '') setRate(null); else if (rate?.endsWith('.')) setRate(rate.slice(0, -1)); }}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            onChange={e => { const x = rateText(e.target.value); if (x != null) setRate(x); }} />
          <i aria-hidden="true"><em>{rate ?? String(l.auto)}</em>%</i>
        </label>
      </div>
      {l.n >= 4 ? <div className="lf-f">
        <span>협의 금액</span>
        <label className="lf-ctl lf-rate" onClick={() => ninp.current?.focus()}>
          <input ref={ninp} type="text" inputMode="decimal" enterKeyHint="done" aria-label="협의 금액" value={nego}
            onFocus={e => setTimeout(() => e.target.scrollIntoView({ block: 'center' }), 300)}
            onBlur={() => { if (nego.endsWith('.')) setNego(nego.slice(0, -1)); }}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            onChange={e => { const x = manText(e.target.value); if (x != null) setNego(x); }} />
          <i aria-hidden="true">{nego ? <><em>{nego}</em>만원</> : <span className="lf-ph">{man(l.normal - l.off)}만원</span>}</i>
        </label>
      </div> : null}
    </div> : <>
      <div className="lf-radios" role="radiogroup" aria-label="프로그램 선택">
        {sets.map(x => <button key={x.base.id} type="button" role="radio" aria-checked={tc.base === x.base.id} className={(t?.base.id === x.base.id) ? 'lf-radio is-on' : 'lf-radio'} onClick={() => setTc(c => ({ ...c, base: x.base.id }))}>
          <i aria-hidden="true" /><span>{x.label}</span><em>{x.base.price != null ? `${man(x.base.price)}만원` : '—'}</em>
        </button>)}
      </div>
      <div className="lf-radios" aria-label="추가 치료 선택">
        {([['lentigo', '흑자 제거'], ['co2', '얼굴 전체 CO₂ 제거']] as const).map(([k, label]) => <button key={k} type="button" role="checkbox" aria-checked={tc[k]} className={tc[k] ? 'lf-radio is-check is-on' : 'lf-radio is-check'} onClick={() => setTc(c => ({ ...c, [k]: !c[k] }))}>
          <i aria-hidden="true" /><span>{label}</span><em>{add1 != null ? `+${man(add1)}만원` : '—'}</em>
        </button>)}
      </div>
    </>}
  </PopShell>;
}

// ② 여드름 4주 ↔ 6주(카프리 추가는 할인이 아니라 더하는 금액 — 4주 쪽만)
export function AcneFocus({ set, opt, onOpt, nav, nameA, nameB }: Common & { set: AcneSet; opt: AcneOpt; onOpt: (o: AcneOpt) => void }) {
  const [open, setOpen] = useState(false);
  const c4 = acneCounts(set.a4.items), c6 = acneCounts(set.a6.items);
  const cur = set.adds.find(x => x.opt === opt) ?? set.adds[0];
  const cnt = (n: number) => (n ? `${n}회` : null);
  return <FocusShell nav={nav} title="치료 구성 및 비용 비교" onCond={() => setOpen(true)} labSub="VAT 포함 · 할인 전 기준"
    a={{ name: nameA(<>여드름 {c4.visits}주</>), won: acneFinal(set, cur.opt) }}
    b={{ name: nameB(<>여드름 {c6.visits}주</>), won: set.a6.price }}
    rows={[
      ['치료 기간', `${c4.visits}주`, `${c6.visits}주`],
      ['여드름 압출', cnt(c4.visits), cnt(c6.visits)],
      ['스케일링', cnt(c4.scaling), cnt(c6.scaling)],
      ['진정 관리', cnt(c4.calm), cnt(c6.calm)],
      ['카프리 레이저', cur.opt === 'none' ? (set.adds.length > 1 ? '선택 추가' : null) : cur.label, c6.capri ? `${c6.capri}회 포함` : null],
    ]}
    foot={`여드름 ${c4.visits}주 프로그램의 카프리 추가 비용은 ‘조건 변경’에서 확인할 수 있습니다.`}>
    {open ? <AcnePop set={set} weeks={c4.visits} opt={cur.opt} onClose={() => setOpen(false)} onApply={o => { onOpt(o); setOpen(false); }} /> : null}
  </FocusShell>;
}

function AcnePop({ set, weeks, opt, onClose, onApply }: { set: AcneSet; weeks: number; opt: AcneOpt; onClose: () => void; onApply: (o: AcneOpt) => void }) {
  const [pick, setPick] = useState<AcneOpt>(opt);
  return <PopShell sub={`여드름 ${weeks}주 · 카프리 레이저 추가`} onClose={onClose} sumLabel={`${weeks}주 최종 금액`} sum={acneFinal(set, pick)} onApply={() => onApply(pick)}>
    <div className="lf-radios" role="radiogroup" aria-label="카프리 레이저 추가">
      {set.adds.map(x => <button key={x.opt} type="button" role="radio" aria-checked={pick === x.opt} className={pick === x.opt ? 'lf-radio is-on' : 'lf-radio'} onClick={() => setPick(x.opt)}>
        <i aria-hidden="true" /><span>{x.label}</span><em>{x.won ? `+${man(x.won)}만원` : '0원'}</em>
      </button>)}
    </div>
  </PopShell>;
}

// 3종 비교(2026-12-19 사용자 '스킨부스터 3종 비교' 조합): 같은 표 모양에 네 칸(이름 · 세 프로그램) — 맨 위 금액 띠, 아래 등록 구성 줄(없으면 '—')
type TripleProg = { id: string; name: string; price: number | null; items: { name: string; qty: number | null; label?: string }[] };
const cellOf = (it?: TripleProg['items'][number]) => (!it ? null : it.qty != null ? `${it.qty}회` : it.label || '포함');
export function TripleCompare({ nav, title, progs }: { nav: ReactNode; title: string; progs: TripleProg[] }) {
  const names = Array.from(new Set(progs.flatMap(p => p.items.map(i => i.name))));
  return <div className="pc-wrap">
    <div className="lf lf-3">
      <div className="lf-nav">{nav}</div>
      <header className="lf-top"><h3>{title}</h3></header>
      <div className="lf-band lf-cols">
        <div className="lf-lab"><b>치료 금액</b><small>VAT 포함</small></div>
        {progs.map(p => <div key={p.id} className="lf-prog"><span className="lf-name3">{p.name}</span><Won v={p.price} /></div>)}
      </div>
      <div className="lf-rows">
        {names.map(n => <div key={n} className="lf-row lf-cols">
          <span className="lf-k">{n}</span>
          {progs.map(p => { const c = cellOf(p.items.find(i => i.name === n)); return <span key={p.id} className={c == null ? 'lf-v is-none' : 'lf-v'}>{c ?? '—'}</span>; })}
        </div>)}
      </div>
    </div>
  </div>;
}
