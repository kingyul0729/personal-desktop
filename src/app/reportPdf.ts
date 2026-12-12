// 아이패드 홈 화면 앱에서 보고서 PDF 만들기(2026-12-13 사용자 '홈화면추가에서는 안돼'):
// 홈 화면 앱은 아이패드가 인쇄 창(window.print)을 막아서, 보고서 칸을 그림으로 떠 A4 장에 나눠 놓고
// PDF 파일을 직접 만든다. 칸(블록)은 장 사이에서 자르지 않고, 한 장보다 긴 칸만 잘라 이어 붙인다.

export const isHomeScreenApp = () => typeof navigator !== 'undefined' && (navigator as unknown as { standalone?: boolean }).standalone === true;

const A4 = { w: 595.28, h: 841.89 }, MARGIN = 28; // pt

export type Piece = { h: number }; // 칸 높이(px, 같은 폭 기준)
export type Slot = { piece: number; y: number; from: number; to: number }; // 장 안 y, 그 칸에서 그릴 범위(px)

// 칸들을 장에 나눔: 남은 자리에 안 들어가면 다음 장, 한 장보다 긴 칸만 잘라서
export function paginate(pieces: Piece[], pageH: number, gap: number): Slot[][] {
  const pages: Slot[][] = [[]];
  let y = 0;
  pieces.forEach((p, i) => {
    if (p.h <= 0) return;
    if (y > 0 && y + p.h > pageH) { pages.push([]); y = 0; }
    let from = 0;
    while (from < p.h) {
      const room = pageH - y, take = Math.min(room, p.h - from);
      pages[pages.length - 1].push({ piece: i, y, from, to: from + take });
      from += take; y += take;
      if (from < p.h) { pages.push([]); y = 0; }
    }
    y += gap;
  });
  return pages.filter(pg => pg.length);
}

// JPEG 장 그림들로 PDF 바이트 만들기(장마다 그림 하나, 여백 안에 폭을 맞춤)
export function jpegPdf(pages: { jpeg: Uint8Array; w: number; h: number }[]): Uint8Array {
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
    const bw = A4.w - MARGIN * 2, sc = bw / pg.w, dh = pg.h * sc;
    obj(pn, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im${i} ${img} 0 R >> >> /Contents ${cs} 0 R >>`]);
    obj(img, [`<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`, pg.jpeg, '\nendstream']);
    const draw = `q ${bw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${MARGIN} ${(A4.h - MARGIN - dh).toFixed(2)} cm /Im${i} Do Q`;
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
  paper.querySelectorAll<HTMLDetailsElement>('details:not([open])').forEach(d => { d.open = true; opened.push(d); });
  paper.classList.add('is-capture');
  try {
    const ratio = 2, W = paper.clientWidth;
    const opts = { pixelRatio: ratio, backgroundColor: '#ffffff', skipFonts: true, width: W, filter: (n: HTMLElement) => !(n.classList && (n.classList.contains('iv-noprint') || n.classList.contains('iv-noprint-edit'))) };
    const kids = Array.from(paper.children).filter((k): k is HTMLElement => k instanceof HTMLElement && !k.classList.contains('iv-noprint') && k.offsetHeight > 0);
    if (kids.length) await toCanvas(kids[0], opts).catch(() => null); // 아이패드 사파리는 첫 그림이 비는 일이 있어 한 번 미리 그림
    const shots: HTMLCanvasElement[] = [];
    for (const k of kids) shots.push(await toCanvas(k, { ...opts, width: k.offsetWidth, height: k.offsetHeight }));
    const pageW = W * ratio, pageH = Math.round(pageW * (A4.h - MARGIN * 2) / (A4.w - MARGIN * 2));
    // 칸 폭이 보고서 폭과 다르면 같은 폭으로 맞춤
    const pieces = shots.map(c => ({ h: Math.round(c.height * (pageW / c.width)) }));
    const pages = paginate(pieces, pageH, 18 * ratio);
    const out: { jpeg: Uint8Array; w: number; h: number }[] = [];
    for (const pg of pages) {
      const cv = document.createElement('canvas'); cv.width = pageW; cv.height = pageH;
      const g = cv.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, pageW, pageH);
      for (const s of pg) {
        const c = shots[s.piece], k = c.width / pageW; // 원본 그림 px / 장 px
        g.drawImage(c, 0, s.from * k, c.width, (s.to - s.from) * k, 0, s.y, pageW, s.to - s.from);
      }
      out.push({ jpeg: b64bytes(cv.toDataURL('image/jpeg', 0.92)), w: pageW, h: pageH });
    }
    return new Blob([jpegPdf(out)], { type: 'application/pdf' });
  } finally {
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
