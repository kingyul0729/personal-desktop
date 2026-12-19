import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X } from 'lucide-react';
import { type LSize } from '../lentigoCompare';
import { liveCalc, liveCounts, liveCycle, liveDiff, liveFromCounts, LIVE_MAX } from '../lentigoLive';

// 흑자 집중 치료 ↔ 스페셜 토닝 비교 그림 위 레이어(2026-12-19 사용자): 그림은 그대로 두고, 그 위에 같은 자리·같은 모양으로
// ① 왼쪽 치료 금액 ② 얼굴 위 흑자·초록 원 ③ '− ○ 흑자 N부위 +' ④ 비용 차이만 덧그림. 자리는 사용자 그림(2980×2108) 기준 비율.
const W = 2980, H = 2108;
const box = (x0: number, y0: number, x1: number, y1: number): CSSProperties => ({ left: `${(x0 / W) * 100}%`, top: `${(y0 / H) * 100}%`, width: `${((x1 - x0) / W) * 100}%`, height: `${((y1 - y0) / H) * 100}%` });
// 흑자 자리: 1번은 그림에 있는 것(누르는 자리만 — 가장 작은 크기가 아니면 그 위에 큰 원을 덧그림), 2번부터 볼·이마·턱 순서로 덧그림
// 원 크기 = 흑자 크기(2026-12-19 사용자 '크기별로 다르게'): 가장 작은 크기 기준, 한 단계마다 지름 16%씩 크게(가장 큰 크기 둘이 붙어도 안 겹치게)
const SPOTS: [number, number][] = [[991, 1036], [1310, 1130], [1030, 1132], [1100, 826], [1250, 826], [1200, 1290]];
const R = 34;
export type LiveState = { sizes: number[]; cur: number };
export const LIVE_START: LiveState = { sizes: [0], cur: 0 };
const man = (won: number) => (won / 10000).toLocaleString('ko-KR', { maximumFractionDigits: 4 });

export function LentigoLive({ sizes, right, rightName, state, onState }: { sizes: LSize[]; right: number; rightName: string; state: LiveState; onState: (s: LiveState) => void }) {
  const list = state.sizes.map(i => sizes[Math.min(i, sizes.length - 1)]);
  const calc = liveCalc(list.map(z => z.price));
  const diff = liveDiff(right, calc.final);
  const [tag, setTag] = useState(-1);
  const [open, setOpen] = useState(false);
  const t = useRef<number>();
  useEffect(() => () => window.clearTimeout(t.current), []);
  const tap = (i: number) => {
    const next = liveCycle(state.sizes, i, sizes.length);
    onState({ sizes: next, cur: next[i] });
    setTag(i); window.clearTimeout(t.current); t.current = window.setTimeout(() => setTag(-1), 1600);
  };
  return <div className="ll-layer">
    <div className="ll-cover ll-price" style={box(760, 470, 1560, 597)}>
      <span className="ll-pricebox">
        {calc.final == null ? <b className="ll-nego">원장님 협의</b> : <b>{man(calc.final)}<small>만원</small></b>}
        {calc.rate ? <i>{Math.round(calc.rate * 100)}% 할인</i> : null}
      </span>
    </div>
    {SPOTS.slice(0, state.sizes.length).map(([x, y], i) => { const k = Math.min(state.sizes[i] ?? 0, sizes.length - 1), r = R * (1 + 0.16 * k);
      return <button key={i} type="button" className={`ll-spot${i === 0 ? (k === 0 ? ' is-base' : ' is-cover') : ''}`} aria-label={`흑자 ${i + 1} ${list[i]?.size ?? ''}`}
      style={box(x - r, y - r, x + r, y + r)} onClick={() => tap(i)}>
      {tag === i && list[i] && <span className="ll-tag">{list[i].size.replace(/\s+/g, ' ')} · {man(list[i].price)}만원</span>}
    </button>; })}
    <div className="ll-cover ll-legend" style={box(860, 1436, 1440, 1534)}>
      <button type="button" className="ll-open" aria-label="흑자 크기 및 개수" onClick={() => setOpen(true)}><i />흑자 {state.sizes.length}부위<ChevronDown size="1.2em" strokeWidth={1.8} /></button>
    </div>
    <div className="ll-cover ll-diff" style={box(60, 1826, 2920, 1992)}>
      {diff.kind === 'left' && <small>{rightName} 쪽이 더 저렴</small>}
      <b>비용 차이</b>
      <b>{diff.kind === 'nego' ? '원장님 협의' : diff.kind === 'same' ? '동일 금액' : `${man(diff.won)}만원`}</b>
    </div>
    {open && <SizePop sizes={sizes} start={liveCounts(state.sizes, sizes.length)} onClose={() => setOpen(false)}
      onApply={counts => { const next = liveFromCounts(counts); onState({ sizes: next, cur: next[next.length - 1] ?? 0 }); setOpen(false); }} />}
  </div>;
}

// 흑자 크기 및 개수 창(2026-12-19 사용자 그림): 화면 가운데, 뒤는 흐리게 — 크기별 금액마다 개수(− N +), 총 N부위 · 할인 · 최종 금액은 바로 계산,
// [적용하기]를 눌러야 비교 그림(금액·치료 범위·비용 차이)에 들어감, ×·바깥·Esc는 버림
function SizePop({ sizes, start, onClose, onApply }: { sizes: LSize[]; start: number[]; onClose: () => void; onApply: (counts: number[]) => void }) {
  const [counts, setCounts] = useState(start);
  const n = counts.reduce((a, b) => a + b, 0);
  const calc = liveCalc(counts.flatMap((c, k) => Array.from({ length: c }, () => sizes[k].price)));
  useEffect(() => { const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }; window.addEventListener('keydown', on, true); return () => window.removeEventListener('keydown', on, true); }, [onClose]);
  const set = (k: number, d: number) => setCounts(c => c.map((v, i) => (i === k ? v + d : v)));
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return createPortal(<div className="ll-popback" onPointerDown={stop} onPointerUp={stop} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="ll-pop" role="dialog" aria-label="흑자 크기 및 개수">
      <header><b>흑자 크기 및 개수</b><button type="button" className="ll-pop-x" aria-label="닫기" onClick={onClose}><X size={24} strokeWidth={1.6} /></button></header>
      <ul>{sizes.map((z, k) => <li key={k}><b title={z.size}>{man(z.price)}만원</b>
        <span className="ll-step"><button type="button" aria-label="빼기" disabled={counts[k] < 1 || n <= 1} onClick={() => set(k, -1)}>−</button><em>{counts[k]}</em>
          <button type="button" aria-label="더하기" disabled={n >= LIVE_MAX} onClick={() => set(k, 1)}>+</button></span></li>)}</ul>
      <div className="ll-pop-sum"><span>총 {n}부위</span>{calc.rate ? <i>{Math.round(calc.rate * 100)}% 할인</i> : null}
        <b>{calc.final == null ? '원장님 협의' : <>{man(calc.final)}<small>만원</small></>}</b></div>
      <button type="button" className="ll-pop-ok" disabled={n < 1} onClick={() => onApply(counts)}>적용하기</button>
    </div>
  </div>, document.body);
}
