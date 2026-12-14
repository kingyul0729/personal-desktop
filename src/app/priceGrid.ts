// 가격표 그림 → 64×90 회색 칸 값(base64) — 선결제가 위치 파일의 grid와 견주어 짝을 찾음(priceTier gridMatch).
import { GRID_W, GRID_H } from './priceTier.ts';
export type Shape = { grid: string | null; tall: boolean };
const cache = new Map<string, Promise<Shape | null>>();
export const loadGrid = (src: string): Promise<string | null> => loadShape(src).then(s => s?.grid ?? null);
// 그림 모양(세로로 긴지) + 칸 값 — 가로·세로 자동 바꾸기와 계산기 자리 확인에 같이 씀
export function loadShape(src: string): Promise<Shape | null> {
  let p = cache.get(src);
  if (!p) {
    p = new Promise<Shape | null>(resolve => {
      const img = new Image();
      img.onload = () => {
        try { // 원래 크기 그대로 칸마다 평균(줄이는 방식이 브라우저마다 달라도 같은 값) — 파이썬 쪽도 같은 칸 경계
          const w = img.naturalWidth, h = img.naturalHeight;
          const c = document.createElement('canvas'); c.width = w; c.height = h;
          const x = c.getContext('2d', { willReadFrequently: true })!; x.drawImage(img, 0, 0);
          const d = x.getImageData(0, 0, w, h).data;
          const sum = new Float64Array(GRID_W * GRID_H), cnt = new Float64Array(GRID_W * GRID_H);
          const cx = new Int32Array(w), cy = new Int32Array(h);
          for (let i = 0; i < w; i++) cx[i] = Math.min(GRID_W - 1, Math.floor(i * GRID_W / w));
          for (let j = 0; j < h; j++) cy[j] = Math.min(GRID_H - 1, Math.floor(j * GRID_H / h)) * GRID_W;
          for (let j = 0, k = 0; j < h; j++) for (let i = 0; i < w; i++, k += 4) { const n = cy[j] + cx[i]; sum[n] += d[k] * 0.299 + d[k + 1] * 0.587 + d[k + 2] * 0.114; cnt[n]++; }
          let out = '';
          for (let n = 0; n < GRID_W * GRID_H; n++) out += String.fromCharCode(Math.round(sum[n] / (cnt[n] || 1)));
          resolve({ grid: btoa(out), tall: h > w });
        } catch { resolve({ grid: null, tall: img.naturalHeight > img.naturalWidth }); }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
    cache.set(src, p);
  }
  return p;
}
