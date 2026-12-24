// 아이패드 홈 화면 앱에서 보고서 PDF 만들기(2026-12-13 사용자 '홈화면추가에서는 안돼'):
// 홈 화면 앱은 아이패드가 인쇄 창(window.print)을 막아서, 보고서 칸을 그림으로 떠 A4 장에 나눠 놓고
// PDF 파일을 직접 만든다. 칸(블록)은 장 사이에서 자르지 않는다(packPages).

export const isHomeScreenApp = () => typeof navigator !== 'undefined' && (navigator as unknown as { standalone?: boolean }).standalone === true;

const A4 = { w: 841.89, h: 595.28 }, MARGIN = 24; // pt, 가로 A4(2026-12-13 사용자 '11페이지 너무한 거 아니냐' — 세로로 쌓지 않고 넓게)

export type Piece = { h: number; breaks?: number[]; newPage?: boolean }; // 칸 높이(px, 같은 폭 기준), 잘라도 되는 자리(줄·칸 사이, 칸 위에서부터 px), 새 장에서 시작
export type Slot = { piece: number; y: number; from: number; to: number }; // 장 안 y, 그 칸에서 그릴 범위(px)

// 칸들을 장에 나눔: 남은 자리에 다 들어가면 그대로, 아니면 줄·칸 사이(breaks)에서 잘라 남은 자리를 채움
// (남은 자리의 40%도 못 채우는 자리뿐이면 다음 장으로), 새 장에서도 맞는 자리가 없으면 장 높이에서 자름
export function paginate(pieces: Piece[], pageH: number, gap: number): Slot[][] {
  const pages: Slot[][] = [[]];
  let y = 0;
  const next = () => { pages.push([]); y = 0; };
  pieces.forEach((p, i) => {
    if (p.h <= 0) return;
    if (y > 0 && (p.newPage || y + gap >= pageH)) next();
    let from = 0;
    while (from < p.h) {
      const room = pageH - y;
      if (p.h - from <= room) { pages[pages.length - 1].push({ piece: i, y, from, to: p.h }); y += p.h - from; break; }
      const cut = Math.max(-1, ...(p.breaks || []).filter(b => b > from && b - from <= room));
      if (cut > from && (y === 0 || cut - from >= room * 0.4)) { pages[pages.length - 1].push({ piece: i, y, from, to: cut }); from = cut; next(); continue; }
      if (y > 0) { next(); continue; }
      pages[pages.length - 1].push({ piece: i, y: 0, from, to: from + room }); from += room; next();
    }
    y += gap;
  });
  return pages.filter(pg => pg.length);
}

// 칸을 자르지 않고 장에 담기(2026-12-24 사용자 '프린트할 때 내용이 끊기거나 흐름이 끊기는 일 없이, A4 가로' ·
// 같은 날 밤 '1쪽에 1번만 있으면 종이 아깝고 흐름 끊겨, 내용을 더해도 자동으로 조절해서 잘리지 않게'):
// 칸(①②…)은 늘 통째로, 순서대로 빈자리 없이 채움(새 장 표시 rp-newpage는 안 씀).
// 모든 장이 같은 배율 — 가장 긴 칸이 한 장에 들어가는 배율부터 줄여 가며
// READ_MIN까지 중 장 수가 가장 적고, 마지막 장 말고는 모든 장이 60% 넘게 차는 가장 큰 배율(1쪽에 한 칸만 남지 않게, 장마다 글자 크기 같게). 내용이 늘면 장이 늘거나 배율이 조금 줄 뿐 잘리지 않음.
// MIN_SCALE보다 더 줄여야 들어가는 아주 긴 칸만 예전처럼 줄 사이에서 나눔(paginate).
export type Page = { slots: Slot[]; scale: number };
const READ_MIN = 0.72, MIN_SCALE = 0.5;
function greedy(pieces: Piece[], pageH: number, gap: number, s: number): Slot[][] {
  const pages: Slot[][] = [[]]; let y = 0;
  pieces.forEach((p, i) => {
    if (p.h <= 0) return;
    const h = p.h * s;
    if (pages[pages.length - 1].length && y + gap * s + h > pageH + 0.5) { pages.push([]); y = 0; }
    const top = pages[pages.length - 1].length ? y + gap * s : 0;
    pages[pages.length - 1].push({ piece: i, y: top / s, from: 0, to: p.h }); y = top + h;
  });
  return pages.filter(pg => pg.length);
}
export function packPages(pieces: Piece[], pageH: number, gap: number): Page[] {
  const live = pieces.map((p, i) => ({ p, i })).filter(x => x.p.h > 0);
  if (!live.length) return [];
  const tallest = Math.max(...live.map(x => x.p.h));
  if (pageH / tallest < MIN_SCALE) { // 아주 긴 칸이 있으면 그 칸만 나누는 예전 방식
    return paginate(pieces, pageH, gap).map(slots => ({ slots, scale: 1 }));
  }
  // 배율 후보(1% 간격): 가장 적은 장 수 → 그중 마지막 장 말고 모든 장이 60% 넘게 차는 것 → 그중 가장 큰 배율
  const top = Math.min(1, pageH / tallest), low = Math.min(top, READ_MIN);
  const fill = (pg: Slot[], sc: number) => { const l = pg[pg.length - 1]; return (l.y + pieces[l.piece].h) * sc / pageH; };
  const cand: { s: number; pages: Slot[][] }[] = [];
  for (let x = top; x >= low - 1e-9; x -= 0.005) cand.push({ s: x, pages: greedy(pieces, pageH, gap, x) });
  const fewest = Math.min(...cand.map(c => c.pages.length));
  const sameN = cand.filter(c => c.pages.length === fewest);
  const full = sameN.filter(c => c.pages.slice(0, -1).every(pg => fill(pg, c.s) >= 0.6));
  const pick = (full.length ? full : sameN)[0];
  const s = pick.s, best = pick.pages;
  return best.map(slots => ({ slots, scale: s }));
}

const ATOM = 'tr, li, h2, h3, h4, p, summary, .rp-row, .rp-m3 > div, .rp-m4 > div, .rp-donut, .rp-meta, .rp-yoy-h, .rp-plan label, .iv-tiles > div';
// 한 칸 안에서 잘라도 되는 자리: 줄·작은 칸의 아래 끝 중 다른 줄을 가로지르지 않는 곳(px, 칸 위 기준)
export function breaksOf(el: HTMLElement, scale: number): number[] {
  const top = el.getBoundingClientRect().top;
  const atoms = Array.from(el.querySelectorAll<HTMLElement>(ATOM)).map(a => { const r = a.getBoundingClientRect(); return [r.top - top, r.bottom - top] as const; }).filter(([t, b]) => b > t);
  const ys = new Set<number>();
  [...atoms.map(([, b]) => b), ...Array.from(el.querySelectorAll<HTMLElement>('.iv-block')).map(b => b.getBoundingClientRect().bottom - top)].forEach(y => {
    if (atoms.some(([t, b]) => t < y - 1 && b > y + 1)) return;
    ys.add(Math.round((y + 1) * scale));
  });
  return [...ys].sort((a, b) => a - b);
}

// JPEG 장 그림들로 PDF 바이트 만들기(장마다 그림 하나, 여백 안에 폭을 맞춤)
export function jpegPdf(pages: { jpeg: Uint8Array; w: number; h: number }[], page: { w: number; h: number } = A4, margin = MARGIN): Uint8Array {
  const A4p = page, MARGINp = margin;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = []; const offsets: number[] = []; let len = 0;
  const push = (b: Uint8Array | string) => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length; };
  const obj = (n: number, body: (string | Uint8Array)[]) => { offsets[n] = len; push(`${n} 0 obj\n`); body.forEach(push); push('\nendobj\n'); };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = pages.length, kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, [`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`]);
  pages.forEach((pg, i) => {
    const pn = 3 + i * 3, img = pn + 1, cs = pn + 2;
    const bw = A4p.w - MARGINp * 2, sc = bw / pg.w, dh = pg.h * sc;
    obj(pn, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4p.w} ${A4p.h}] /Resources << /XObject << /Im${i} ${img} 0 R >> >> /Contents ${cs} 0 R >>`]);
    obj(img, [`<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`, pg.jpeg, '\nendstream']);
    const draw = `q ${bw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${MARGINp} ${(A4p.h - MARGINp - dh).toFixed(2)} cm /Im${i} Do Q`;
    obj(cs, [`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`]);
  });
  const total = 3 + n * 3, xref = len;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const b64bytes = (dataUrl: string) => { const s = atob(dataUrl.slice(dataUrl.indexOf(',') + 1)); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

// 화면의 보고서(.iv-paper)를 PDF로: 바로 아래 칸마다 그림으로 떠서 A4 장에 배치
export async function paperToPdf(paper: HTMLElement): Promise<Blob> {
  const { toCanvas } = await import('./vendor/htmlToImage.js');
  const opened: HTMLDetailsElement[] = [];
  paper.querySelectorAll<HTMLDetailsElement>('details:not([open]):not(.rp-fold-keep)').forEach(d => { d.open = true; opened.push(d); });
  paper.classList.add('is-capture');
  // 가로 A4 폭으로 다시 배치해서 그림(세로 아이패드에서도 좌우 칸이 그대로) — 그동안은 흰 가림막
  const wrap = paper.closest<HTMLElement>('.sf-wrap');
  const cover = document.createElement('div');
  cover.textContent = 'PDF 만드는 중…';
  cover.setAttribute('style', 'position:fixed;inset:0;z-index:2147483000;background:#fff;display:flex;align-items:center;justify-content:center;font-size:15px;color:#737b87');
  document.body.appendChild(cover);
  wrap?.classList.add('is-pdf-wide');
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    const ratio = 2, W = paper.clientWidth;
    const opts = { pixelRatio: ratio, backgroundColor: '#ffffff', skipFonts: true, width: W, filter: (n: HTMLElement) => !(n.classList && (n.classList.contains('iv-noprint') || n.classList.contains('iv-noprint-edit'))) };
    let kids = Array.from(paper.children).filter((k): k is HTMLElement => k instanceof HTMLElement && !k.classList.contains('iv-noprint') && k.offsetHeight > 0);
    // 연말 보고(2026-12-15 사용자 시안): 머리(.rp-yhead)는 장마다 위에, 출력 줄(.iv-foot)은 장마다 아래 + 오른쪽 'NN / NN'
    const head = kids.find(k => k.classList.contains('rp-yhead')) || null;
    const foot = head ? kids.find(k => k.classList.contains('iv-foot')) || null : null;
    if (head) kids = kids.filter(k => k !== head && k !== foot);
    if (kids.length) await toCanvas(kids[0], opts).catch(() => null); // 아이패드 사파리는 첫 그림이 비는 일이 있어 한 번 미리 그림
    const shots: HTMLCanvasElement[] = [];
    for (const k of kids) shots.push(await toCanvas(k, { ...opts, width: k.offsetWidth, height: k.offsetHeight }));
    const pageW = W * ratio, pageH = Math.round(pageW * (A4.h - MARGIN * 2) / (A4.w - MARGIN * 2));
    const headShot = head ? await toCanvas(head, { ...opts, width: head.offsetWidth, height: head.offsetHeight }) : null;
    const footShot = foot ? await toCanvas(foot, { ...opts, width: foot.offsetWidth, height: foot.offsetHeight }) : null;
    const fit = (c: HTMLCanvasElement | null) => (c ? Math.round(c.height * (pageW / c.width)) : 0);
    const gap = 18 * ratio, headH = fit(headShot), footH = fit(footShot);
    const top = headH ? headH + gap : 0, bodyH = pageH - top - (footH ? footH + gap : 0);
    // 칸 폭이 보고서 폭과 다르면 같은 폭으로 맞춤
    const pieces = shots.map((c, i) => ({ h: Math.round(c.height * (pageW / c.width)), breaks: breaksOf(kids[i], ratio * (pageW / c.width)), newPage: kids[i].classList.contains('rp-newpage') }));
    const pages = packPages(pieces, bodyH, gap);
    const out: { jpeg: Uint8Array; w: number; h: number }[] = [];
    for (const pg of pages) {
      const cv = document.createElement('canvas'); cv.width = pageW; cv.height = pageH;
      const g = cv.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, pageW, pageH);
      if (headShot) g.drawImage(headShot, 0, 0, pageW, headH);
      const sc = pg.scale, x0 = (pageW - pageW * sc) / 2; // 장을 줄이면 가로 가운데
      for (const s of pg.slots) {
        const c = shots[s.piece], k = c.width / pageW; // 원본 그림 px / 장 px
        g.drawImage(c, 0, s.from * k, c.width, (s.to - s.from) * k, x0, top + s.y * sc, pageW * sc, (s.to - s.from) * sc);
      }
      if (footShot) {
        const fy = pageH - footH; g.drawImage(footShot, 0, fy, pageW, footH);
        const no = (v: number) => String(v).padStart(2, '0'), cy = fy + footH / 2 + 4 * ratio;
        g.textAlign = 'right'; g.textBaseline = 'middle';
        g.font = `400 ${12 * ratio}px -apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif`; g.fillStyle = '#8a9099';
        const tail = ` / ${no(pages.length)}`, tw = g.measureText(tail).width; g.fillText(tail, pageW, cy);
        g.font = `700 ${12 * ratio}px -apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif`; g.fillStyle = '#20252d';
        g.fillText(no(out.length + 1), pageW - tw - 6 * ratio, cy);
      }
      out.push({ jpeg: b64bytes(cv.toDataURL('image/jpeg', 0.92)), w: pageW, h: pageH });
    }
    return new Blob([jpegPdf(out)], { type: 'application/pdf' });
  } finally {
    wrap?.classList.remove('is-pdf-wide'); cover.remove();
    paper.classList.remove('is-capture');
    opened.forEach(d => { d.open = false; });
  }
}

// 만든 PDF 내보내기: 공유 창(파일에 저장 · 프린트)이 되면 그것, 아니면 파일 열기
export async function sharePdf(blob: Blob, name: string) {
  const file = new File([blob], name, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] })) { try { await nav.share({ files: [file], title: name.replace(/\.pdf$/, '') }); return; } catch (e) { if ((e as Error).name === 'AbortError') return; } }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// 순서지 한 장을 세로 A4 PDF로(2026-12-15 사용자 '프린트 안 눌려' — 홈 화면 앱은 인쇄 창이 막혀 보고서처럼 PDF 공유 창으로)
// 그림을 손대지 않고 A4 세로 한 장에 비율 그대로 가운데(여백 0, 남는 자리는 흰색) — 인쇄 창의 @page sheet(contain)와 같은 모양
export async function imagePdf(src: string): Promise<Blob> {
  const img = new Image(); img.decoding = 'async'; img.src = src;
  await img.decode();
  const W = 1654, H = 2339; // A4 세로 200dpi
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); if (!g) throw new Error('그림을 만들지 못했습니다');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const sc = Math.min(W / img.naturalWidth, H / img.naturalHeight), w = img.naturalWidth * sc, h = img.naturalHeight * sc;
  g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  return new Blob([jpegPdf([{ jpeg: b64bytes(c.toDataURL('image/jpeg', 0.92)), w: W, h: H }], { w: 595.28, h: 841.89 }, 0)], { type: 'application/pdf' });
}
