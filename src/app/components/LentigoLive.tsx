import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { type LSize } from '../lentigoCompare';
import { liveAdd, liveCalc, liveCycle, liveDiff, liveRemove, LIVE_MAX } from '../lentigoLive';

// 흑자 집중 치료 ↔ 스페셜 토닝 비교 그림 위 레이어(2026-12-19 사용자): 그림은 그대로 두고, 그 위에 같은 자리·같은 모양으로
// ① 왼쪽 치료 금액 ② 얼굴 위 흑자·초록 원 ③ '− ○ 흑자 N부위 +' ④ 비용 차이만 덧그림. 자리는 사용자 그림(2980×2108) 기준 비율.
const W = 2980, H = 2108;
const box = (x0: number, y0: number, x1: number, y1: number): CSSProperties => ({ left: `${(x0 / W) * 100}%`, top: `${(y0 / H) * 100}%`, width: `${((x1 - x0) / W) * 100}%`, height: `${((y1 - y0) / H) * 100}%` });
// 흑자 자리: 1번은 그림에 있는 것(누르는 자리만), 2번부터 볼·이마·턱 순서로 덧그림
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
    {SPOTS.slice(0, state.sizes.length).map(([x, y], i) => <button key={i} type="button" className={`ll-spot${i === 0 ? ' is-base' : ''}`} aria-label={`흑자 ${i + 1} ${list[i]?.size ?? ''}`}
      style={box(x - R, y - R, x + R, y + R)} onClick={() => tap(i)}>
      {tag === i && list[i] && <span className="ll-tag">{list[i].size.replace(/\s+/g, ' ')} · {man(list[i].price)}만원</span>}
    </button>)}
    <div className="ll-cover ll-legend" style={box(860, 1436, 1440, 1534)}>
      <button type="button" aria-label="흑자 빼기" disabled={state.sizes.length <= 1} onClick={() => onState({ ...state, sizes: liveRemove(state.sizes) })}>−</button>
      <span><i />흑자 {state.sizes.length}부위</span>
      <button type="button" aria-label="흑자 더하기" disabled={state.sizes.length >= LIVE_MAX} onClick={() => onState({ ...state, sizes: liveAdd(state.sizes, state.cur) })}>+</button>
    </div>
    <div className="ll-cover ll-diff" style={box(60, 1826, 2920, 1992)}>
      {diff.kind === 'left' && <small>{rightName} 쪽이 더 저렴</small>}
      <b>비용 차이</b>
      <b>{diff.kind === 'nego' ? '원장님 협의' : diff.kind === 'same' ? '동일 금액' : `${man(diff.won)}만원`}</b>
    </div>
  </div>;
}
