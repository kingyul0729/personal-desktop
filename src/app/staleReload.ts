// 숨겨 둔 화면은 자료가 바뀌어도 바로 읽지 않고, 다시 볼 때 한 번만 새로 읽는다(D1 하루 읽기 한도 — 연말 보고는 한 번에 12달을 읽음).
export function staleReload(reload: () => void) {
  let shown = false, stale = false;
  return {
    changed: () => { if (shown) reload(); else stale = true; },
    show: (v: boolean) => { shown = v; if (v && stale) { stale = false; reload(); } },
  };
}
