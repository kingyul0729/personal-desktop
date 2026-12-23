import { RE_RATE } from '../consultMode';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react';
import { Check, ChevronDown, Maximize2, Menu, ChevronLeft, Images, ChevronRight, Eraser, FolderInput, GripVertical, Minus, Pencil, PenLine, Plus, Printer, Trash2, Undo2, X } from 'lucide-react';
import { INK_COLORS, InkLayer, NOTE_W, type InkTool, type Stroke } from './StudyInk';
import { createPortal } from 'react-dom';
import { KittyDialog } from './KittyDialog';
import { askConfirm } from './AlertDialog';
import { LoadingBox, SavingMark } from './Feedback';
import { announceTrash, useTrashChange } from '../trash';
import { ProgramCompare, ProgramEditor, emptyPrograms, loadPrograms, sendPrograms, type CompareStart, type ProgramData } from './PriceProgramCompare';
import { EMPTY_COST, costMenu, docHint, looseName, pickProgram, type CostData, type CostRow } from '../costPairs';
import { type PriceFiles, type PriceFolder, type PriceImage } from '../priceFiles';
import { TIERS, tierPrices, spotsFor, doctorPages, type Doc, type PriceSpot, type SpotSheet } from '../priceTier';
import { loadGrid } from '../priceGrid';
import { lentigoSizes, toneOf, toneSets, tonePrice } from '../lentigoCompare';
import { LentigoLive, LIVE_START, type LiveState } from './LentigoLive';
import { reOk, payCalc, hairPkg, type PayRate, buildCatalog, cartTotals, groupCatalog, groupSingle, itemBase, itemBases, itemFromSpot, itemPrice, matchGroup, PROGRAM_CATS, SINGLE_CATS, type CartItem, type CartTab } from '../tierCart';
import { imagePdf, isHomeScreenApp, sharePdf } from '../reportPdf';
import { manwon, tierExcluded } from '../eventCompare';
import { priceGaps } from '../priceGaps';

// 가격표(2026-11-21 사용자가 다른 앱 화면으로 지정 — 폴더·썸네일을 눌러 여는 방식 대신 '탭에서 바로 넘겨 보기'):
// 맨 위 카테고리 탭(이름 + 장수) → 고른 탭의 가격표가 화면 가득, 좌우로 밀거나 ‹ › 로 넘김, 아래 점 + 'N / M'.
// 아이패드를 돌리면 가로·세로 그림 중 맞는 것(한쪽만 있으면 있는 것). 한 번 탭 = 버튼 숨기기/보이기, 두 번 탭 = 2.5배 확대(다시 두 번 탭 = 원래).
// [편집]: 가격표마다 한 줄 — ≡ 끌어서 순서, 가로·세로 칸(빈 칸 누르면 올리기, 채운 칸 누르면 교체), 이름 고치기, 삭제, 맨 아래 가격표 추가,
// 탭 이름 고치기·삭제·새 탭·묶음 파일로 넣기. 색은 앱 기본색 그대로(갈색 배경 안 씀).
const ZOOM = 2.5;
const post = async (body: unknown) => {
  const response = await fetch('/api/price-files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '저장하지 못했습니다. 다시 시도해 주세요.');
  return data as PriceFiles;
};
const sendImage = async (fields: Record<string, string | File>) => {
  const form = new FormData(); for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const response = await fetch('/api/price-images', { method: 'POST', body: form });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '올리지 못했습니다. 다시 시도해 주세요.');
  return data as PriceFiles;
};
const useTall = () => {
  const get = () => typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
  const [tall, setTall] = useState(get);
  useEffect(() => { const on = () => setTall(get()); window.addEventListener('resize', on); window.addEventListener('orientationchange', on); return () => { window.removeEventListener('resize', on); window.removeEventListener('orientationchange', on); }; }, []);
  return tall;
};
export const sideOf = (image: PriceImage, tall: boolean) => (tall ? image.variants?.portrait : image.variants?.landscape) || image.src;

type Dialog = { type: 'name'; image: PriceImage } | { type: 'folder'; folder?: PriceFolder } | { type: 'add'; file: File; folderId?: string };
// 순서지(2026-11-27 사용자 '프로그램마다 순서지 그림을 넣고 그대로 프린트'): 이름이 '순서지'인 탭에 그림을 모아 두고 탭 줄에는 안 보임
const SHEET = '순서지';
// 주차(2026-12-02 사용자 '프로그램 설명 중 환자가 주차를 물으면 주차 설명 페이지도, 따로 떨어진 화면은 싫어' · 고른 안 '작은 버튼 → 위에 덮는 창'):
// 이름이 '주차'인 숨은 탭에 그림을 모으고(탭 줄·편집 목록에 안 보임), 그림 이름이 지금 탭 이름으로 시작하면(예: '색소', '색소 2') 그 탭의 주차 그림.
const WEEKS = '주차';
// 비교 화면에서 고른 프로그램(A 먼저)과 이름이 맞는 주차 그림부터 — 띄어쓰기·'03'의 0은 무시('스페셜토닝 3' ↔ '스페셜 토닝 03 …')
const normName = (s: string) => s.replace(/[\s·]/g, '').replace(/(^|\D)0(\d)/g, '$1$2');
const weeksTitle = (image: PriceImage, cat: string) => image.name.startsWith(`${cat} `) ? image.name.slice(cat.length + 1) : image.name;
// 여러 주차 그림이 맞으면 이름이 가장 긴 것(2026-12-02 사용자 '4회 + 카프리 레이저 2회는 스케일링에 카프리 레이저 같이' — 그 프로그램 그림이 4회 그림보다 먼저)
const weeksIndex = (images: PriceImage[], cat: string, name: string) => { const n = normName(name); let best = -1, len = 0; images.forEach((x, i) => { const core = normName(weeksTitle(x, cat)); if (core && n.includes(core) && core.length > len) { best = i; len = core.length; } }); return best; };
// 2026-12-02 사용자 '해당 주차만 볼 수 있게': 보고 있는 프로그램과 이름이 맞는 주차 그림만(비교 화면은 A·B 것) — 맞는 게 없으면 없음(다른 프로그램 것을 보이지 않음)
export const weeksOnly = (images: PriceImage[], cat: string, names: string[]) =>
  [...new Set(names.map(n => weeksIndex(images, cat, n)).filter(i => i >= 0))].map(i => images[i]);
// 설명 그림(2026-12-07 사용자 '가격 상담하면서 보여 줄 그림, 색소는 색소일 때만·여드름은 여드름일 때만, 펜 되고 전후는 눌러서 넘어가게'):
// 이름이 '설명 그림'인 숨은 탭, 그림 이름 = '탭 묶음 [번호]'(예: '색소 스타룩스 전후 1'·'색소 스타룩스 전후 2' = 한 묶음, 눌러서 다음 장)
const PICS = '설명 그림';
// 만들어 둔 비용 비교 그림(2026-12-19 사용자) — 숨은 탭, 그림 이름은 비교 조합 파일의 images.name
const COSTS = '비용 비교';
type PicGroup = { label: string; images: PriceImage[] };
export const picGroups = (images: PriceImage[], cat: string): PicGroup[] => {
  const out: PicGroup[] = [];
  for (const x of images) { const label = weeksTitle(x, cat).replace(/\s+\d+$/, '') || cat; const g = out.find(o => o.label === label); if (g) g.images.push(x); else out.push({ label, images: [x] }); }
  return out;
};
// 보고 있는 가격표(비교 화면은 A·B) 이름에 묶음 이름의 낱말(' · '로 나눈 것)이 들어 있으면 그 묶음부터
export const picStart = (groups: PicGroup[], names: string[]) => {
  const ns = names.map(normName);
  const i = groups.findIndex(g => g.label.split(' · ').some(part => { const k = normName(part); return k.length > 1 && ns.some(n => n.includes(k)); }));
  return Math.max(0, i);
};
// 선결제권 가격표(2026-12-09 사용자 '모든 카테고리 공통 가격표 전환 · 오른쪽 위 가격 기준 버튼 하나 · 정가 가격표에서는 지금 시술의 선결제가만'):
// 숨은 탭 '선결제 300'·'선결제 400'·'선결제 500'에 같은 모양의 할인 가격표를 두고(그림 이름 = '탭 가격표 이름'), 정가 가격표와는 이름 낱말로 짝을 찾음
// 선결제권 전용 가격표 탭(2026-12-09 만들었다가 같은 날 사용자 '별도 페이지 삭제'로 뺌) — 남아 있으면 탭 줄에 안 보이게, 로그인 중 한 번 휴지통으로
const tierFolder = (t: string) => `선결제 ${t}`;
const isTierFolder = (name: string) => TIERS.some(t => tierFolder(t) === name);
const weeksFor = (all: PriceImage[], cat: string) => cat ? all.filter(i => i.name === cat || i.name.startsWith(`${cat} `)) : [];

// 가격표 캡처·저장 막기(2026-12-15 사용자 '다른 컴퓨터·태블릿에서 캡처 못하게, 캡처 시 흰 화면, 저장도 안 되게')
// 웹 화면은 기기의 캡처 버튼을 알 수 없어(아이패드·아이폰 화면 캡처는 아무 신호가 없음) 알 수 있는 때만 가린다:
// 창이 다른 곳으로 넘어감(캡처 도구·다른 앱) · 화면이 숨겨짐 · Print Screen · ⌘/Win + Shift(맥·윈도우 캡처 단축키) → 흰 화면,
// 인쇄 창 단축키는 막음, 그림 길게 누르기·오른쪽 클릭·끌어 놓기 저장 없음(CSS·contextmenu), 인쇄하면 가격표 그림은 빈칸(순서지 프린트만 예외)
const GUARD = '.price-board, .pb-full, .pb-pics, .pb-weeks-back, .pb-print-root';
const priceShown = () => !!document.querySelector('.pb-full, .pb-pics, .pb-weeks-back') || !!(document.querySelector('.price-board') as HTMLElement | null)?.offsetParent;
// 2026-12-24 사용자 '화면 분할로 차트와 같이 띄워': 아이패드는 화면 분할·슬라이드 오버에서 차트 쪽을 누르기만 해도 창이 벗어난 것(blur)으로 잡혀
// 가격표가 하얗게 됐음 → 터치 기기는 창 벗어남으로는 가리지 않고(화면이 실제로 숨겨질 때만), 돌아올 때 창 선택(focus)도 기다리지 않음. 컴퓨터는 그대로.
const splitDevice = () => typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && !/Windows/.test(navigator.userAgent);
function PriceCheck({ sheets, programs }: { sheets: SpotSheet[]; programs: { category: string; name: string; price: number | null }[] }) {
  const r = useMemo(() => priceGaps(sheets, programs), [sheets, programs]);
  if (!sheets.length || !programs.length) return null;
  const doc = (d: string) => (d === 'main' ? ' (대표 원장님)' : d === 'sub' ? ' (부원장님)' : '');
  return <details className={`pb-check${r.gaps.length ? ' is-gap' : ''}`}>
    <summary>가격 점검<b>{r.gaps.length ? `다른 금액 ${r.gaps.length}곳` : '다른 금액 없음'}</b><small>같은 이름 {r.compared}곳</small></summary>
    {r.gaps.length > 0 && <table><thead><tr><th>탭 · 이름</th><th>가격표</th><th>프로그램 비교</th></tr></thead>
      <tbody>{r.gaps.map((g, i) => <tr key={i}><td>{g.folder} · {g.label}{doc(g.doc)}</td><td>{manwon(g.sheetPrice)}</td><td>{g.programPrices.map(manwon).join(' · ')}</td></tr>)}</tbody></table>}
  </details>;
}
function useCaptureShield() {
  useEffect(() => {
    let timer = 0;
    const tablet = splitDevice();
    const set = (on: boolean) => document.body.classList.toggle('is-pb-shield', on);
    const on = () => { if (priceShown()) set(true); };
    const blur = () => { if (!tablet) on(); };
    const offSoon = (ms = 0) => { window.clearTimeout(timer); timer = window.setTimeout(() => { if (document.visibilityState === 'visible' && (tablet || document.hasFocus())) set(false); }, ms); };
    const flash = () => { on(); window.clearTimeout(timer); timer = window.setTimeout(() => offSoon(), 1500); };
    const down = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') { flash(); return; }
      if (e.shiftKey && (e.metaKey || e.key === 'Meta' || e.key === 'OS')) on();
      if ((e.metaKey || e.ctrlKey) && /^[ps]$/i.test(e.key) && priceShown()) { e.preventDefault(); flash(); }
    };
    const up = (e: KeyboardEvent) => { if (e.key === 'PrintScreen') { flash(); return; } if (!e.shiftKey || !e.metaKey) offSoon(800); };
    const vis = () => { if (document.visibilityState === 'hidden') on(); else offSoon(300); };
    const menu = (e: Event) => { if ((e.target as Element | null)?.closest?.(GUARD)) e.preventDefault(); };
    const drag = (e: DragEvent) => { if ((e.target as Element | null)?.closest?.(GUARD)) e.preventDefault(); };
    const focus = () => offSoon(200);
    window.addEventListener('blur', blur); window.addEventListener('focus', focus);
    window.addEventListener('pagehide', on);
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('keydown', down, true); window.addEventListener('keyup', up, true);
    document.addEventListener('contextmenu', menu, true); document.addEventListener('dragstart', drag, true);
    return () => {
      window.clearTimeout(timer); set(false);
      window.removeEventListener('blur', blur); window.removeEventListener('focus', focus); window.removeEventListener('pagehide', on);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true);
      document.removeEventListener('contextmenu', menu, true); document.removeEventListener('dragstart', drag, true);
    };
  }, []);
}

// 가격표 워터마크는 2026-12-15 사용자 '하단 문장도 삭제'로 모두 뺌(대각선 반복은 앞서 뺌) — `os.css` '가격표 워터마크' 블록만 남음
const EMPTY_FILES: PriceFiles = { authenticated: false, folders: [], images: [] };

export function FileExplorer({ onFolders, goto, onLocation }: { onFolders?: (folders: { id: string; name: string }[]) => void; goto?: { id: string; n: number }; onLocation?: (id: string) => void } = {}) {
  const [files, setFiles] = useState<PriceFiles>(EMPTY_FILES); // 예전 기본 가격표(스페셜 토닝 1 등)가 불러오기 전에 먼저 뜨지 않게(2026-12-15 사용자 '1번 먼저 떠, 삭제해줘')
  useCaptureShield();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('price-tab') || ''; } catch { return ''; } });
  const [pages, setPages] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState(false);
  // 꽉 찬 화면(2026-12-14 사용자 '시계 줄까지 안 보이게, 가격표와 카테고리만 꽉 차게, 버튼 방식도 됨'): 왼쪽 메뉴를 숨기고 기기 전체 화면을 요청.
  // 사파리에서는 시계·배터리 줄까지 숨고, 홈 화면 앱은 아이패드가 전체 화면을 막아 왼쪽 메뉴만 숨음.
  const [focus, setFocus] = useState(false);
  useEffect(() => { document.body.classList.toggle('is-pb-focus', focus); return () => document.body.classList.remove('is-pb-focus'); }, [focus]);
  useEffect(() => {
    const d = document as Document & { webkitFullscreenElement?: Element };
    let was = false;
    const on = () => { const now = !!(document.fullscreenElement || d.webkitFullscreenElement); if (was && !now) setFocus(false); was = now; };
    document.addEventListener('fullscreenchange', on); document.addEventListener('webkitfullscreenchange', on);
    return () => { document.removeEventListener('fullscreenchange', on); document.removeEventListener('webkitfullscreenchange', on); };
  }, []);
  const toggleFocus = () => {
    const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    const quiet = (r: unknown) => { if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {}); };
    try {
      if (focus) { if (document.fullscreenElement || d.webkitFullscreenElement) quiet(document.exitFullscreen ? document.exitFullscreen() : d.webkitExitFullscreen?.()); }
      else quiet(el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.());
    } catch { /* 안 되는 기기 */ }
    setFocus(v => !v);
  };
  const [pending, setPending] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState('');
  const tall = useTall();
  // 프로그램 비교(2026-11-26 사용자): [한 장] [프로그램 비교] — 비교는 상담용이라 탭 줄·편집 버튼 숨김
  const [mode, setMode] = useState<'one' | 'compare' | 'print'>(() => { try { const m = localStorage.getItem('price-mode'); return m === 'compare' || m === 'print' ? m : 'one'; } catch { return 'one'; } });
  useEffect(() => { try { localStorage.setItem('price-mode', mode); } catch { /* 이 기기 편의 */ } }, [mode]);
  const [programs, setPrograms] = useState<ProgramData>(emptyPrograms);
  useEffect(() => { if (editing) loadPrograms().then(setPrograms).catch(() => undefined); }, [editing]);

  async function refresh(signal?: AbortSignal) {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/price-files', { signal, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setFiles(data);
    } catch (e) { if ((e as Error).name !== 'AbortError') setError('가격표를 불러오지 못했습니다.'); }
    finally { if (!signal?.aborted) setLoading(false); }
  }
  useEffect(() => { const c = new AbortController(); void refresh(c.signal); return () => c.abort(); }, []);
  useTrashChange('price', () => { void refresh(); });
  // 탭이 화면 위에 있으니 왼쪽 메뉴에는 하위 목록을 두지 않는다(고르면 메뉴가 접힘)
  useEffect(() => { onFolders?.([]); }, []);
  const folders = files.folders.filter(f => f.name !== SHEET && f.name !== WEEKS && f.name !== PICS && f.name !== COSTS && !isTierFolder(f.name));
  const sheetFolder = files.folders.find(f => f.name === SHEET);
  const sheets = useMemo(() => files.images.filter(i => i.folderId === sheetFolder?.id), [files.images, sheetFolder?.id]);
  const weeksFolder = files.folders.find(f => f.name === WEEKS);
  const allWeeks = useMemo(() => files.images.filter(i => i.folderId === weeksFolder?.id), [files.images, weeksFolder?.id]);
  const picsFolder = files.folders.find(f => f.name === PICS);
  const allPics = useMemo(() => files.images.filter(i => i.folderId === picsFolder?.id), [files.images, picsFolder?.id]);
  const [picsOpen, setPicsOpen] = useState(false);
  const [compareCat, setCompareCat] = useState(''), [compareNames, setCompareNames] = useState<string[]>([]);
  const [weeksOpen, setWeeksOpen] = useState(false), [weeksFrom, setWeeksFrom] = useState<string[] | null>(null);
  const current = folders.find(f => f.id === tab || f.id.endsWith(`:${tab}`)) ?? folders[0];
  useEffect(() => { if (current) { try { localStorage.setItem('price-tab', current.id); } catch { /* 이 기기 편의 */ } onLocation?.(current.id); } }, [current?.id]);
  useEffect(() => { if (goto) setTab(goto.id); }, [goto?.n]);
  const baseImages = useMemo(() => files.images.filter(i => i.folderId === current?.id), [files.images, current?.id]);
  // 가격 기준(정가 · 300 · 400 · 500): 이 탭에 선결제 가격표가 있을 때만 버튼, 상담마다 새로 고르게 기기에 기억하지 않음
  const [docs, setDocs] = useState<Record<string, Doc>>({});
  const doc: Doc = docs[current?.id ?? ''] ?? 'main';
  const docImages = editing ? null : doctorPages(baseImages, doc);
  const images = docImages ?? baseImages;
  const tierGone = useRef(false);
  useEffect(() => {
    if (tierGone.current || !files.authenticated) return;
    const old = files.folders.filter(f => isTierFolder(f.name));
    if (!old.length) return;
    tierGone.current = true;
    void (async () => { let now = files; for (const f of old) { try { now = await post({ action: 'delete-folder', id: f.id }); } catch { /* 다음에 다시 */ tierGone.current = false; } } setFiles(now); announceTrash('price'); })();
  }, [files.authenticated, files.folders]);
  // 선결제가 위치(가격 옆 선물 카드) — 그림마다 가격 자리·정가, /api/unit-prices?kind=spots(코드에 금액 없음)
  const [spotSheets, setSpotSheets] = useState<SpotSheet[]>([]);
  useEffect(() => { fetch('/api/unit-prices?kind=spots', { cache: 'no-store' }).then(r => r.ok ? r.json() : { sheets: [] }).then(d => setSpotSheets(Array.isArray(d.sheets) ? d.sheets : []), () => undefined); }, []);
  // 가격표 장마다 연결한 비용 비교(2026-12-19 사용자) — 아래 페이지 표시 바를 0.6초 길게 누르면 1개는 바로, 2개 이상은 가운데 고르기 창
  const [costData, setCostData] = useState<CostData>(EMPTY_COST);
  useEffect(() => { fetch('/api/unit-prices?kind=pairs', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(d => { if (d?.data?.programs) setCostData(d.data); }, () => undefined); }, []);
  const costFolder = files.folders.find(f => f.name === COSTS);
  const [cmpImgs, setCmpImgs] = useState<{ label: string; image: PriceImage }[]>([]);
  const [cmpStart, setCmpStart] = useState<CompareStart | null>(null), [cmpPick, setCmpPick] = useState<{ title: string | null; rows: CostRow[] } | null>(null);
  const openCost = (r: CostRow) => { setCmpPick(null);
    const pool = files.images.filter(i => i.folderId === costFolder?.id);
    setCmpImgs((r.images ?? []).map(m => ({ label: m.label || '', image: pool.find(i => looseName(i.name) === looseName(m.name)) })).filter((x): x is { label: string; image: PriceImage } => !!x.image));
    setCmpStart({ members: r.members, label: r.label, doc: docHint(images[page]?.name ?? ''), n: Date.now() }); };
  const weeksCat = mode === 'compare' ? compareCat : current?.name ?? '';
  const weeks = weeksFor(allWeeks, weeksCat);
  const pageKey = `${current?.id ?? ''}${docImages ? `:${doc}` : ''}`;
  const page = Math.min(pages[pageKey] ?? 0, Math.max(0, images.length - 1));
  const weeksNames = mode === 'compare' ? compareNames : images[page] ? [images[page].name] : [];
  const weeksHere = weeksOnly(weeks, weeksCat, weeksNames);
  const pics = picGroups(weeksFor(allPics, weeksCat), weeksCat);
  const canPics = pics.length > 0; // 빈 '설명 그림' 버튼(추가용)은 환자 화면에 안 보이게 — 추가는 [편집] 안에서
  const go = (n: number) => current && setPages(p => ({ ...p, [pageKey]: Math.max(0, Math.min(images.length - 1, n)) }));
  // 가격 옆 선물 카드 자리(선결제권 적용가 비교)
  // 그림 칸 값(이름이 달라도 그림으로 짝) — 위치 자료가 있을 때만, 지금 보이는 그림(기기 방향대로 가로·세로)으로 셈
  // 2026-12-15 사용자 '가로 세로 버전 변환 시 각각 이미지에 맞게': 가로·세로 그림마다 따로 위치 자료(grid로 갈림)
  const [grids, setGrids] = useState<Record<string, string>>({});
  const gridSrc = images[page] ? sideOf(images[page], tall) : '';
  const gridWait = spotSheets.some(s => s.grid) && !grids[gridSrc];
  useEffect(() => { if (!gridSrc || !spotSheets.some(s => s.grid) || grids[gridSrc]) return; let live = true; void loadGrid(gridSrc).then(g => { if (live && g) setGrids(m => ({ ...m, [gridSrc]: g })); }); return () => { live = false; }; }, [gridSrc, spotSheets]);
  const hereSpots: PriceSpot[] = current && images[page] && !gridWait ? spotsFor(spotSheets, current.name, images[page].name, grids[gridSrc]).map(sp => tierExcluded({ category: current.name, name: sp.label }) ? { ...sp, blocked: true } : sp) : []; // 할인 제외 상품(이벤트가·제모 패키지·리프팅 고객가)은 눌러도 '중복 할인 불가'만 (2026-12-16 사용자)

  const run = async (job: () => Promise<PriceFiles>, done = '') => {
    setPending(true); setError(''); setNotice('');
    try { setFiles(await job()); if (done) setNotice(done); return true; }
    catch (e) { setError((e as Error).message || '저장하지 못했습니다.'); return false; }
    finally { setPending(false); }
  };
  // 파일 고르기(가격표 추가 / 가로·세로 교체 / 묶음 파일)
  const picker = useRef<HTMLInputElement>(null);
  const pickFor = useRef<null | ((file: File) => void)>(null);
  const pick = (accept: string, then: (file: File) => void) => { pickFor.current = then; if (picker.current) { picker.current.accept = accept; picker.current.click(); } };
  const IMG = 'image/jpeg,image/png,image/webp';
  const tooBig = (f: File) => { if (f.size > 10 * 1024 * 1024) { setError('10MB 이하의 이미지를 골라 주세요.'); return true; } return false; };
  const replace = (image: PriceImage, side: 'landscape' | 'portrait') => pick(IMG, f => { if (!tooBig(f)) void run(() => sendImage({ file: f, id: image.id, side })); });
  const removePortrait = async (image: PriceImage) => {
    if (!await askConfirm({ title: '삭제하시겠습니까?', message: `‘${image.name}’ 세로 그림`, kind: 'delete' })) return;
    void run(() => post({ action: 'remove-portrait', id: image.id }));
  };
  const removeImage = async (image: PriceImage) => {
    if (!await askConfirm({ title: '삭제하시겠습니까?', message: `‘${image.name}’`, kind: 'delete' })) return;
    if (await run(() => post({ action: 'delete-image', id: image.id }), '휴지통으로 이동했습니다.')) announceTrash('price');
  };
  const removeFolder = async (folder: PriceFolder) => {
    if (!await askConfirm({ title: '삭제하시겠습니까?', message: `‘${folder.name}’ 탭 · 가격표 ${images.length}장`, kind: 'delete' })) return;
    if (await run(() => post({ action: 'delete-folder', id: folder.id }), '휴지통으로 이동했습니다.')) { announceTrash('price'); setTab(''); }
  };
  const openDialog = (d: Dialog) => { setError(''); setDialog(d); setName(d.type === 'name' ? d.image.name : d.type === 'folder' ? d.folder?.name ?? '' : d.file.name.replace(/\.[^.]+$/, '')); };
  const saveDialog = async () => {
    if (!dialog || !name.trim()) return;
    const d = dialog;
    const ok = await run(() => d.type === 'name' ? post({ action: 'edit-image', id: d.image.id, name: name.trim(), folderId: d.image.folderId })
      : d.type === 'folder' ? post({ action: d.folder ? 'rename-folder' : 'create-folder', id: d.folder?.id, name: name.trim(), variant: 'heart' })
        : sendImage({ file: d.file, name: name.trim(), folderId: d.folderId ?? current!.id }));
    if (ok) {
      setDialog(null);
      if (d.type === 'folder' && !d.folder) setFiles(f => { const made = f.folders.find(x => x.name === name.trim()); if (made) setTab(made.id); return f; });
    }
  };
  // 순서 바꾸기: ≡ 를 잡고 위아래로 끌기 → 놓으면 저장
  const [drag, setDrag] = useState<{ id: string; y0: number; dy: number; h: number; from: number } | null>(null);
  const dragTo = drag ? Math.max(0, Math.min(images.length - 1, drag.from + Math.round(drag.dy / drag.h))) : -1;
  const ordered = useMemo(() => {
    if (!drag) return images;
    const list = images.slice(); const [moved] = list.splice(drag.from, 1); list.splice(dragTo, 0, moved); return list;
  }, [images, drag, dragTo]);
  const startDrag = (e: RPointerEvent, image: PriceImage, index: number) => {
    const row = (e.currentTarget as HTMLElement).closest('.pb-row') as HTMLElement | null;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ id: image.id, y0: e.clientY, dy: 0, h: (row?.offsetHeight ?? 90) + 10, from: index });
  };
  const endDrag = () => {
    if (!drag || !current) return;
    const ids = ordered.map(i => i.id); const changed = dragTo !== drag.from;
    setDrag(null);
    if (changed) { setFiles(f => ({ ...f, images: [...f.images.filter(i => i.folderId !== current.id), ...ids.map(id => f.images.find(i => i.id === id)!)] })); void run(() => post({ action: 'reorder', folderId: current.id, ids })); }
  };
  // 묶음 파일로 넣기(2026-11-13): { format: 'dachaeum-pricelist', folders: [{ name, images: [{ name, type, data }] }] } — 같은 이름 탭이면 거기에, 같은 이름 가격표는 건너뜀
  // 묶음 파일(2026-11-22 세로 그림 함께): 그림마다 { name, type, data, portrait?: { type, data } } — 세로가 있으면 같은 가격표의 세로 칸으로.
  // 같은 이름이 이미 있으면 그림은 그대로 두고, 세로 칸이 비어 있을 때만 세로를 채움. 다 넣은 뒤 탭 안 순서는 파일 순서대로(파일에 없는 가격표는 뒤에).
  const importBundle = async (file: File) => {
    setPending(true); setError(''); setNotice('');
    let added = 0, skipped = 0, tall = 0, replaced = 0, trashed = 0, now = files;
    const toFile = (name: string, x: { type?: string; data: string }) => { const type = x.type || 'image/webp'; return new File([Uint8Array.from(atob(x.data), c => c.charCodeAt(0))], `${name}.${type.split('/')[1]}`, { type }); };
    try {
      const j = JSON.parse(await file.text());
      if (j?.format === 'dachaeum-compare-pairs') { // 비용 비교 조합 파일도 같은 버튼으로(통째로 바뀜)
        const r = await fetch('/api/unit-prices?kind=pairs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(j) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || '비용 비교를 저장하지 못했습니다.');
        const data = d.data as CostData;
        const miss = data.sheets.filter(sh => !now.images.some(im => { const fo = now.folders.find(x => x.id === im.folderId); return fo && costMenu({ ...data, sheets: [sh] }, fo.name, im.name).rows.length; })).map(sh => `${sh.folder} ${sh.sheet}`);
        setCostData(data); setNotice(miss.length ? `비용 비교 ${data.combos.length}개 · 맞는 가격표 없음: ${miss.join(', ')}` : `비용 비교 ${data.combos.length}개`); return;
      }
      if (j?.format === 'dachaeum-price-spots') { // 선결제가 위치 파일도 같은 버튼으로
        const r = await fetch('/api/unit-prices?kind=spots', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(j) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || '선결제가 위치를 저장하지 못했습니다.');
        const sheets = d.sheets as SpotSheet[]; // 앱 가격표 중 짝이 없는 장은 알림(이름이 달라 안 붙는 것을 바로 알게)
        const pairs = now.images.flatMap(im => { const fo = now.folders.find(x => x.id === im.folderId); return fo ? [im.variants?.landscape || im.src, im.variants?.portrait].filter((u): u is string => !!u).map(u => ({ fo: fo.name, name: im.name, u })) : []; });
        const appGrids = await Promise.all(pairs.map(x => loadGrid(x.u)));
        const miss = sheets.filter(sh => !pairs.some((x, i) => spotsFor(sheets, x.fo, x.name, appGrids[i] ?? undefined) === sh.spots));
        setSpotSheets(sheets); setNotice(miss.length ? `선결제가 위치 ${sheets.length - miss.length}장 · 맞는 가격표 없음: ${miss.map(x => `${x.folder} ${x.name}`).join(', ')}` : `선결제가 위치 ${sheets.length}장`); return;
      }
      if (j?.format !== 'dachaeum-pricelist' || !Array.isArray(j.folders)) throw new Error('가격표 묶음 파일이 아니에요.');
      for (const f of j.folders as { name: string; images: { name: string; type: string; data: string; portrait?: { type: string; data: string } }[] }[]) {
        let folder = now.folders.find(x => x.name === f.name);
        if (!folder) { now = await post({ action: 'create-folder', name: f.name, variant: 'heart' }); folder = now.folders.find(x => x.name === f.name); if (!folder) throw new Error(`'${f.name}' 탭을 만들지 못했어요.`); }
        for (const image of f.images || []) {
          let item = now.images.find(x => x.folderId === folder!.id && x.name === image.name);
          // replace: true(2026-11-27 사용자 새 리프팅 가격표) — 같은 이름 가격표는 같은 자리에서 가로·세로 그림만 바꿈
          if (item && j.replace) { now = await sendImage({ file: toFile(image.name, image), id: item.id, side: 'landscape' }); replaced++; item = now.images.find(x => x.id === item!.id) ?? item;
            if (image.portrait) { now = await sendImage({ file: toFile(`${image.name}-세로`, image.portrait), id: item.id, side: 'portrait' }); tall++; } setFiles(now); continue; }
          if (item) skipped++;
          else { now = await sendImage({ file: toFile(image.name, image), name: image.name, folderId: folder.id }); added++; item = now.images.filter(x => x.folderId === folder!.id && x.name === image.name).pop(); }
          if (image.portrait && item && !item.ownPortrait) { now = await sendImage({ file: toFile(`${image.name}-세로`, image.portrait), id: item.id, side: 'portrait' }); tall++; }
          setFiles(now);
        }
        // trash: ['이름'] = 그 탭의 예전 가격표를 휴지통으로(2026-12-02 스페셜 토닝 03·04 가격표 바꿈 — '· 얼굴 전체 추가' 대신 1가지 선택·2가지 모두)
        for (const n of (f as { trash?: string[] }).trash || []) { const old = now.images.find(x => x.folderId === folder!.id && x.name === n); if (old) { now = await post({ action: 'delete-image', id: old.id }); trashed++; } }
        // only: true(2026-12-07 사용자 '새 것만 남기기') = 이 탭에서 파일에 없는 예전 가격표는 휴지통으로(복원 가능), keep: ['흑자'] 처럼 이름에 든 글자로 남길 것을 지정
        const fo = f as { only?: boolean; keep?: string[] };
        if (fo.only) { const names0 = (f.images || []).map(x => x.name), keep = fo.keep || [];
          for (const old of now.images.filter(x => x.folderId === folder!.id && !names0.includes(x.name) && !keep.some(k => x.name.includes(k)))) { now = await post({ action: 'delete-image', id: old.id }); trashed++; } }
        // 순서: 파일 그림들은 파일 순서대로, 탭 안에서 그중 맨 먼저 있던 자리에(없으면 맨 끝) — 다른 가격표 순서는 그대로
        const names = (f.images || []).map(x => x.name), inTab = now.images.filter(x => x.folderId === folder!.id);
        const mine = names.map(n => inTab.find(x => x.name === n)?.id).filter((x): x is string => !!x), at = inTab.findIndex(x => names.includes(x.name));
        const before = (at < 0 ? inTab : inTab.slice(0, at)).filter(x => !names.includes(x.name)), after = at < 0 ? [] : inTab.slice(at).filter(x => !names.includes(x.name));
        const ids = [...before.map(x => x.id), ...mine, ...after.map(x => x.id)];
        if (ids.length > 1) now = await post({ action: 'reorder', folderId: folder.id, ids });
      }
      setNotice([`${added}장 넣음`, replaced ? `바꾼 ${replaced}장` : '', trashed ? `휴지통 ${trashed}장` : '', tall ? `세로 ${tall}장` : '', skipped ? `이미 있는 ${skipped}장` : ''].filter(Boolean).join(' · '));
      if (trashed) announceTrash('price');
    } catch (e) { setError(`${(e as Error).message || '파일을 읽지 못했어요.'}${added ? ` (${added}장까지 넣음)` : ''}`); }
    finally { setFiles(now); setPending(false); }
  };

  // 순서지 추가: 그림이면 이름을 받아 '순서지' 탭에(없으면 만듦), 묶음 파일(.json)이면 묶음 넣기와 같은 길
  const addSheet = () => pick(`${IMG},application/json,.json`, async f => {
    if (/json/.test(f.type) || f.name.endsWith('.json')) { void importBundle(f); return; }
    if (tooBig(f)) return;
    let id = sheetFolder?.id;
    if (!id) { try { setPending(true); const now = await post({ action: 'create-folder', name: SHEET, variant: 'heart' }); setFiles(now); id = now.folders.find(x => x.name === SHEET)?.id; } catch (e) { setError((e as Error).message); } finally { setPending(false); } }
    if (id) openDialog({ type: 'add', file: f, folderId: id });
  });
  // 주차 그림 추가: 이름은 지금 탭 이름으로 채워 둠('주차' 숨은 탭이 없으면 만듦)
  const addWeeks = () => pick(`${IMG},application/json,.json`, async f => {
    if (/json/.test(f.type) || f.name.endsWith('.json')) { void importBundle(f); return; }
    if (tooBig(f)) return;
    let id = weeksFolder?.id;
    if (!id) { try { setPending(true); const now = await post({ action: 'create-folder', name: WEEKS, variant: 'heart' }); setFiles(now); id = now.folders.find(x => x.name === WEEKS)?.id; } catch (e) { setError((e as Error).message); } finally { setPending(false); } }
    if (id) { setError(''); setDialog({ type: 'add', file: f, folderId: id }); const base = (weeksFrom ?? weeksNames)[0]; setName(base ? (base.startsWith(`${weeksCat} `) ? base : `${weeksCat} ${base}`) : weeksCat); }
  });
  // 설명 그림 추가: 이름은 지금 탭 이름으로 채워 둠('설명 그림' 숨은 탭이 없으면 만듦), 묶음 파일(.json)이면 묶음 넣기와 같은 길
  const addPics = () => pick(`${IMG},application/json,.json`, async f => {
    if (/json/.test(f.type) || f.name.endsWith('.json')) { void importBundle(f); return; }
    if (tooBig(f)) return;
    let id = picsFolder?.id;
    if (!id) { try { setPending(true); const now = await post({ action: 'create-folder', name: PICS, variant: 'heart' }); setFiles(now); id = now.folders.find(x => x.name === PICS)?.id; } catch (e) { setError((e as Error).message); } finally { setPending(false); } }
    if (id) { setError(''); setDialog({ type: 'add', file: f, folderId: id }); setName(`${weeksCat} `); }
  });
  const removePics = async (image: PriceImage) => {
    if (!await askConfirm({ title: '삭제하시겠습니까?', message: `‘${image.name}’ 설명 그림`, kind: 'delete' })) return;
    if (await run(() => post({ action: 'delete-image', id: image.id }), '휴지통으로 이동했습니다.')) announceTrash('price');
  };
  const removeWeeks = async (image: PriceImage) => {
    if (!await askConfirm({ title: '삭제하시겠습니까?', message: `‘${image.name}’ 주차`, kind: 'delete' })) return;
    if (await run(() => post({ action: 'delete-image', id: image.id }), '휴지통으로 이동했습니다.')) announceTrash('price');
  };
  const removeSheet = async (image: PriceImage) => {
    if (!await askConfirm({ title: '삭제하시겠습니까?', message: `‘${image.name}’ 순서지`, kind: 'delete' })) return;
    if (await run(() => post({ action: 'delete-image', id: image.id }), '휴지통으로 이동했습니다.')) announceTrash('price');
  };

  // 프로그램 파일({format:'dachaeum-programs', lines:[{category, name, feature, fit}], programs:[{category, name, price?, items?, line?, desc?, fit?}]}) — 같은 탭·같은 이름은 고침(설명만 든 파일이면 금액·구성은 그대로)
  const importPrograms = async (file: File) => {
    setPending(true); setError(''); setNotice('');
    try {
      const j = JSON.parse(await file.text());
      const next = await sendPrograms({ action: 'import', ...j });
      setPrograms(next); setNotice(`프로그램 ${next.programs.length}개 · 라인 ${next.lines.length}개`);
    } catch (e) { setError(e instanceof SyntaxError ? '프로그램 파일이 아니에요.' : (e as Error).message); }
    finally { setPending(false); }
  };

  return <div className={`price-board${editing ? ' is-editing' : ''}`} aria-label="가격표 보관함">
    {createPortal(<div className="pb-shield" aria-hidden="true" />, document.body)}
    <header className="pb-top">
      <button type="button" className="pb-menu" aria-label="메뉴" onClick={() => window.dispatchEvent(new Event('app-menu'))}><Menu size={20} strokeWidth={1.8} /></button>
      <h2>가격표</h2>
      {mode !== 'one' && !editing ? <span className="pb-spacer" /> : <nav className="pb-tabs" aria-label="카테고리">
        {folders.map(f => { const n = files.images.filter(i => i.folderId === f.id).length; return <button key={f.id} type="button" className={f.id === current?.id ? 'is-on' : ''} onClick={() => setTab(f.id)}>{f.name}<small>{n}</small></button>; })}
        {editing && <button type="button" className="pb-tab-add" onClick={() => openDialog({ type: 'folder' })}><Plus size={15} />탭</button>}
      </nav>}
      {!editing && mode !== 'print' && canPics && <button type="button" className={`pb-weeks${pics.length ? '' : ' is-empty'}`} onClick={() => setPicsOpen(true)}><Images size={16} />설명 그림</button>}
      {!editing && files.authenticated && <div className="pb-modes" role="group" aria-label="보기">
        <button type="button" aria-pressed={mode === 'one'} onClick={() => setMode('one')}>한 장</button>
        <button type="button" aria-pressed={mode === 'compare'} onClick={() => setMode('compare')}>프로그램 비교</button>
        <button type="button" aria-pressed={mode === 'print'} onClick={() => setMode('print')}>순서지</button></div>}
      {!editing && <button type="button" className="pb-focus" aria-label={focus ? '꽉 찬 화면 끄기' : '꽉 찬 화면'} aria-pressed={focus} onClick={toggleFocus}><Maximize2 size={16} strokeWidth={1.8} /></button>}
      {mode !== 'one' && !editing ? null : files.authenticated ? <button type="button" className={`pb-edit${editing ? ' is-on' : ' is-quiet'}`} aria-label={editing ? '완료' : '편집'} title={editing ? undefined : '편집'} onClick={() => { setEditing(v => !v); setError(''); setNotice(''); }}>{editing ? '완료' : <Pencil size={15} />}</button>
        : <a className="pb-edit" href="/signin-with-chatgpt?return_to=%2F" target="_top">로그인</a>}
    </header>
    {(error || notice) && <p className={`pb-msg${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>{error || notice}{pending && <SavingMark />}</p>}
    {editing ? <div className="pb-edit-list">
      {current && <div className="pb-folder-tools">
        <button type="button" onClick={() => openDialog({ type: 'folder', folder: current })}><Pencil size={14} />탭 이름</button>
        <button type="button" disabled={pending} onClick={() => void removeFolder(current)}><Trash2 size={14} />탭 삭제</button>
        <button type="button" disabled={pending} onClick={() => pick('application/json,.json', f => void importBundle(f))}><FolderInput size={14} />묶음 파일로 넣기</button>
        <button type="button" disabled={pending} onClick={() => pick('application/json,.json', f => void importPrograms(f))}><FolderInput size={14} />프로그램 파일로 넣기</button>
        <button type="button" disabled={pending} onClick={() => setPicsOpen(true)}><Images size={14} />설명 그림</button>
      </div>}
      <PriceCheck sheets={spotSheets} programs={programs.programs} />
      {ordered.map(image => <div key={image.id} className={`pb-row${drag?.id === image.id ? ' is-drag' : ''}`}>
        <button type="button" className="pb-grip" aria-label={`${image.name} 순서 옮기기`} style={{ touchAction: 'none' }}
          onPointerDown={e => startDrag(e, image, images.indexOf(image))} onPointerMove={e => drag && setDrag({ ...drag, dy: e.clientY - drag.y0 })} onPointerUp={endDrag} onPointerCancel={() => setDrag(null)}><GripVertical size={18} /></button>
        <button type="button" className="pb-th" aria-label={`${image.name} 가로 그림 교체`} onClick={() => replace(image, 'landscape')}><img src={image.variants?.landscape || image.src} alt="" loading="lazy" /><span>가로</span></button>
        {image.hasPortrait ? <span className="pb-th is-tall"><button type="button" aria-label={`${image.name} 세로 그림 교체`} onClick={() => replace(image, 'portrait')}><img src={image.variants?.portrait} alt="" loading="lazy" /><span>세로</span></button>
          {image.ownPortrait && <button type="button" className="pb-th-x" aria-label={`${image.name} 세로 그림 빼기`} onClick={() => void removePortrait(image)}><X size={12} /></button>}</span>
          : <button type="button" className="pb-th is-tall is-empty" aria-label={`${image.name} 세로 그림 올리기`} onClick={() => replace(image, 'portrait')}><Plus size={14} />세로</button>}
        <button type="button" className="pb-name" onClick={() => openDialog({ type: 'name', image })}>{image.name}<small>{image.hasPortrait ? '가로 · 세로' : '가로만'}</small></button>
        <div className="pb-acts"><button type="button" onClick={() => replace(image, 'landscape')}>교체</button><button type="button" onClick={() => void removeImage(image)}>삭제</button></div>
      </div>)}
      {current && <button type="button" className="pb-add" disabled={pending} onClick={() => pick(IMG, f => { if (!tooBig(f)) openDialog({ type: 'add', file: f }); })}><Plus size={16} />가격표 추가</button>}
      {current && <ProgramEditor category={current.name} data={programs} onChange={setPrograms} />}
    </div>
      : mode === 'compare' ? <ProgramCompare onCategory={(c, names) => { setCompareCat(c); setCompareNames(names); }} />
      : mode === 'print' ? <SheetPrint sheets={sheets} loading={loading} pending={pending} onAdd={addSheet} onRemove={image => void removeSheet(image)} />
      : images.length ? <>{docImages && <div className="pb-docs" role="group" aria-label="원장님">
        {([['main', '대표 원장님'], ['sub', '부원장님']] as const).map(([d, n]) => <button key={d} type="button" aria-pressed={doc === d} onClick={() => current && setDocs(o => ({ ...o, [current.id]: d }))}>{n}</button>)}
      </div>}<Pager key={pageKey} images={images} page={page} tall={tall} onPage={go} label={current?.name ?? ''} spots={hereSpots} catalog={spotSheets} onPics={canPics ? () => setPicsOpen(true) : undefined}
        onHold={() => { const m = current && images[page] ? costMenu(costData, current.name, images[page].name) : null; if (!m?.rows.length) return; if (m.rows.length === 1) openCost(m.rows[0]); else setCmpPick(m); }} /></>
        : <div className="pb-empty">{loading ? <LoadingBox label="가격표 불러오는 중…" /> : '가격표 없음'}</div>}
    {cmpStart && <CostPage start={cmpStart} pics={cmpImgs} tall={tall} onClose={() => setCmpStart(null)} />}
    {cmpPick && <CostPick title={cmpPick.title} rows={cmpPick.rows} onPick={openCost} onClose={() => setCmpPick(null)} />}
    {weeksOpen && <WeeksView label={weeksCat} images={weeksFrom ? weeksOnly(weeks, weeksCat, weeksFrom) : weeksHere} tall={tall} canEdit={files.authenticated} pending={pending} onAdd={addWeeks} onRemove={image => void removeWeeks(image)} onClose={() => { setWeeksOpen(false); setWeeksFrom(null); }} />}
    {picsOpen && <PicsView label={weeksCat} groups={pics} start={picStart(pics, weeksNames)} tall={tall} canEdit={files.authenticated && editing} pending={pending} onAdd={addPics} onRemove={image => void removePics(image)} onClose={() => setPicsOpen(false)} />}
    <input ref={picker} type="file" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) pickFor.current?.(f); }} />
    {dialog && <KittyDialog title={dialog.type === 'folder' ? (dialog.folder ? '탭 이름' : '새 탭') : dialog.type === 'add' ? (dialog.folderId ? (dialog.folderId === weeksFolder?.id ? '주차 그림 추가' : dialog.folderId === picsFolder?.id ? '설명 그림 추가' : '순서지 추가') : '가격표 추가') : '가격표 이름'} onClose={() => !pending && setDialog(null)} busy={pending}>
      <form onSubmit={e => { e.preventDefault(); void saveDialog(); }}>
        <label className="kitty-field">{dialog.type === 'folder' ? '탭 이름' : dialog.type === 'add' && dialog.folderId ? (dialog.folderId === weeksFolder?.id || dialog.folderId === picsFolder?.id ? '이름 (탭 이름으로 시작)' : '프로그램 이름') : '가격표 이름'}<input autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} disabled={pending} /></label>
        {error && <p className="kitty-error" role="alert">{error}</p>}
        <footer className="kitty-dialog-actions"><button type="button" onClick={() => setDialog(null)} disabled={pending}>취소</button><button type="submit" className="kitty-primary" disabled={pending || !name.trim()}>{pending ? <><SavingMark />저장 중…</> : '저장'}</button></footer>
      </form>
    </KittyDialog>}
  </div>;
}

// 넘겨 보기(2026-11-22 사용자 화면대로, 가격표 색은 손대지 않고 틀만): 탭 아래에 한 장씩(비율 유지), 좌우로 밀거나 ‹ › 로 넘김, 아래 점 + 'N / M'.
// 그림을 한 번 누르면 꽉 찬 화면(왼쪽 메뉴·탭 없이) — 위 오른쪽 '탭 N / M · − · + · 닫기', 양옆 ‹ ›, 한 번 탭 = 버튼 숨기기/보이기, 두 번 탭 = 2.5배.
function Pager({ images, page, tall, onPage, label, onWeeks, onPics, onHold, spots = [], catalog = [] }: { images: PriceImage[]; page: number; tall: boolean; onPage: (n: number) => void; label: string; onWeeks?: (names: string[]) => void; onPics?: () => void; onHold?: () => void; spots?: PriceSpot[]; catalog?: SpotSheet[] }) {
  const hold = useHold(onHold);
  const [full, setFull] = useState(false);
  const [controls, setControls] = useState(true);
  const [zoom, setZoom] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const tapTimer = useRef<number>();
  const [dx, setDx] = useState(0);
  const image = images[page];
  // 기기 방향대로 가로·세로 그림(2026-12-15 사용자 '가로 세로 자동으로 안돼'). 선결제가 위치는 가로 그림에서 뽑은 자리라 세로 그림일 땐 계산기 아이콘을 숨김.
  const src = sideOf(image, tall);
  // 펜(2026-12-07 사용자 '가격표에 펜기능' — 꽉 찬 화면에서만, 상담 중에만: 저장 안 함, 장을 넘기거나 닫으면 지움)
  const [tool, setTool] = useState<InkTool | null>(null), [ink, setInk] = useState<Stroke[]>([]), [ratio, setRatio] = useState(1.414);
  const [spotOpen, setSpotOpen] = useState(-1);
  useEffect(() => { setZoom(1); setDx(0); setInk([]); setSpotOpen(-1); }, [page, tall, full]);
  useEffect(() => { if (!full) setTool(null); }, [full]);
  // 꽉 찬 화면 = 기기 전체 화면도 함께(2026-12-07 사용자 '위 시계 줄조차 안 나왔으면' — 브라우저가 허락할 때만, 안 되면 그냥 앱 안 꽉 찬 화면)
  const openFull = () => { setControls(true); setFull(true); const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    try { const r = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.(); if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {}); } catch { /* 안 되는 기기 */ } };
  const closeFull = () => { setFull(false); const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    try { if (d.fullscreenElement) void d.exitFullscreen().catch(() => {}); else if (d.webkitFullscreenElement) d.webkitExitFullscreen?.(); } catch { /* */ } };
  useEffect(() => { // 앞뒤 장 미리 받아 두기
    for (const n of [page - 1, page + 1]) if (images[n]) { const img = new Image(); img.src = sideOf(images[n], tall); }
  }, [page, tall, images]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest('input,textarea,dialog') || document.querySelector('.pb-weeks-back, .pb-pics, .pb-tierpop, .pb-costpage')) return; // 주차 창이 위에 떠 있으면 그 창만
      if (e.key === 'ArrowRight') onPage(page + 1); if (e.key === 'ArrowLeft') onPage(page - 1); if (e.key === 'Escape') closeFull();
    };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, [page, onPage]);
  const zoomAt = (to: number, x?: number, y?: number) => {
    const el = stage.current; setZoom(to);
    if (!el || to === 1) return;
    const r = el.getBoundingClientRect(); const fx = x === undefined ? 0.5 : (x - r.left) / r.width, fy = y === undefined ? 0.5 : (y - r.top) / r.height;
    requestAnimationFrame(() => { el.scrollLeft = fx * el.scrollWidth - r.width / 2; el.scrollTop = fy * el.scrollHeight - r.height / 2; });
  };
  // 꽉 찬 화면에서는 가격표 그림 아무 데나 0.6초 길게 눌러도 비용 비교(2026-12-19 사용자 '전체화면일 때도 내가 보여지게' — 위 줄이 숨겨져 있어도 됨)
  const holdT = useRef<number>(), held = useRef(false);
  const holdOff = () => window.clearTimeout(holdT.current);
  useEffect(() => holdOff, []);
  const onDown = (e: RPointerEvent) => { if (tool || (e.pointerType === 'mouse' && e.button !== 0)) return; touch.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId };
    held.current = false; holdOff(); if (full && onHold) holdT.current = window.setTimeout(() => { held.current = true; touch.current = null; setDx(0); onHold(); }, HOLD_MS); };
  const onMove = (e: RPointerEvent) => { const s = touch.current; if (!s || s.id !== e.pointerId) return; if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) holdOff(); if (zoom > 1) return; const mx = e.clientX - s.x; if (Math.abs(mx) > Math.abs(e.clientY - s.y)) setDx(mx); };
  const onUp = (e: RPointerEvent) => {
    holdOff(); if (held.current) { held.current = false; return; }
    const s = touch.current; touch.current = null; if (!s || s.id !== e.pointerId) return;
    const mx = e.clientX - s.x, my = e.clientY - s.y; setDx(0);
    if (zoom === 1 && Math.abs(mx) > 50 && Math.abs(mx) > Math.abs(my) * 1.3) { onPage(page + (mx < 0 ? 1 : -1)); return; }
    if (Math.abs(mx) > 10 || Math.abs(my) > 10) return;
    if (!full) { openFull(); return; }
    const prev = lastTap.current, now = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    if (prev && now.t - prev.t < 300 && Math.hypot(now.x - prev.x, now.y - prev.y) < 30) { window.clearTimeout(tapTimer.current); lastTap.current = null; zoomAt(zoom > 1 ? 1 : ZOOM, e.clientX, e.clientY); return; }
    lastTap.current = now; window.clearTimeout(tapTimer.current); tapTimer.current = window.setTimeout(() => setControls(v => !v), 260);
  };
  const nav = <>
    <button type="button" className="pb-float pb-nav is-prev" aria-label="이전 가격표" disabled={page === 0} onClick={() => onPage(page - 1)}><ChevronLeft size={22} /></button>
    <button type="button" className="pb-float pb-nav is-next" aria-label="다음 가격표" disabled={page >= images.length - 1} onClick={() => onPage(page + 1)}><ChevronRight size={22} /></button>
  </>;
  const body = <div className={full ? 'pb-full' : 'pb-view'} role={full ? 'dialog' : undefined} aria-label={full ? `${label} 가격표 크게 보기` : undefined}>
    <div ref={stage} className={`pb-stage${zoom > 1 ? ' is-zoom' : ''}`} style={{ touchAction: zoom > 1 ? 'pan-x pan-y' : 'pan-y' }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { holdOff(); touch.current = null; setDx(0); }} onContextMenu={full && onHold ? (e => e.preventDefault()) : undefined}>
      <div className="pb-inkbox" style={zoom > 1 ? { width: `${zoom * 100}%` } : { transform: dx ? `translateX(${dx}px)` : undefined }}>
        <img key={image.id + String(tall)} src={src} alt={image.name} draggable={false}
          onLoad={e => { const im = e.currentTarget; if (im.naturalWidth) setRatio(im.naturalHeight / im.naturalWidth); }} />
        {!tool && spots.map((sp, i) => sp.base && !basesOf(spots, sp).length ? null : <button key={i} type="button" className={`pb-spot${sp.table ? ' is-table' : ''}${spotOpen === i ? ' is-on' : ''}`} aria-label={sp.table ? `${sp.label} 선결제권 적용가` : `${sp.label} ${manwon(sp.price)} 선결제권 적용가`} aria-expanded={spotOpen === i}
          style={{ left: `${sp.x0 * 100}%`, top: `${sp.y0 * 100}%`, width: `${(sp.x1 - sp.x0) * 100}%`, height: `${(sp.y1 - sp.y0) * 100}%` }} onPointerDown={stop} onPointerUp={stop} onClick={() => setSpotOpen(v => v === i ? -1 : i)} />)}
        {!tool && spots[spotOpen]?.table && <TierTable key={spotOpen} spot={spots[spotOpen]} onClose={() => setSpotOpen(-1)} />}
        {!tool && spots[spotOpen] && !spots[spotOpen].table && <TierCompare key={spotOpen} spot={spots[spotOpen]} spots={spots} cat={label} sheetName={image.name} catalog={catalog} re={RE_TABS.test(label)} onClose={() => setSpotOpen(-1)} />}
        {full && (tool || ink.length > 0) && <InkLayer strokes={ink} tool={tool} onChange={setInk} scroller={() => stage.current} vb={[NOTE_W, Math.round(NOTE_W * ratio)]} />}
      </div>
    </div>
    {full ? controls && <>
      {tool ? <div className="pb-full-bar is-pen" role="toolbar" aria-label="펜">
        {INK_COLORS.map(([c, n]) => <button key={c} type="button" aria-label={n} aria-pressed={tool.kind === 'pen' && tool.color === c} className="pb-pen-color" style={{ color: c }} onClick={() => setTool({ kind: 'pen', color: c })}><i /></button>)}
        <button type="button" aria-label="지우개" aria-pressed={tool.kind === 'erase'} onClick={() => setTool({ kind: 'erase' })}><Eraser size={17} /></button>
        <button type="button" aria-label="되돌리기" disabled={!ink.length} onClick={() => setInk(v => v.slice(0, -1))}><Undo2 size={17} /></button>
        <button type="button" className="pb-full-txt" disabled={!ink.length} onClick={() => setInk([])}>지우기</button>
        <button type="button" className="pb-full-txt is-strong" onClick={() => setTool(null)}>완료</button>
      </div> : <div className="pb-full-bar"><span className={onHold ? 'pb-full-hold' : undefined} {...hold}>{label} {page + 1} / {images.length}</span>
        <button type="button" aria-label="축소" disabled={zoom === 1} onClick={() => zoomAt(1)}><Minus size={17} /></button>
        <button type="button" aria-label="확대" disabled={zoom > 1} onClick={() => zoomAt(ZOOM)}><Plus size={17} /></button>
        <button type="button" aria-label="펜" onClick={() => setTool({ kind: 'pen', color: INK_COLORS[2][0] })}><PenLine size={17} /></button>
        {onPics && <button type="button" className="pb-full-txt" onClick={onPics}>설명 그림</button>}
        {onWeeks && <button type="button" className="pb-full-txt" onClick={() => onWeeks([image.name])}>주차</button>}
        <button type="button" className="pb-full-txt is-strong" onClick={closeFull}>닫기</button></div>}
      {nav}
    </> : <>
      {nav}
      <div className="pb-dots" aria-label={`${page + 1} / ${images.length}`} {...hold}>{images.length <= 12 && images.map((x, i) => <button key={x.id} type="button" aria-label={x.name} className={i === page ? 'is-on' : ''} onClick={() => onPage(i)} />)}<span>{page + 1} / {images.length}</span></div>
    </>}
  </div>;
  return full ? <>{createPortal(body, document.body)}<div className="pb-view" /></> : body;
}

const stop = (e: RPointerEvent) => e.stopPropagation();
// 0.6초 길게 누르기(2026-12-19 사용자 — 아래 페이지 표시 바): 손가락이 10px 넘게 움직이거나 일찍 떼면 취소, 길게 누른 뒤의 점 누르기(장 넘김)는 막음
export const HOLD_MS = 600;
function useHold(onHold?: () => void) {
  const t = useRef<number>(), at = useRef<{ x: number; y: number } | null>(null), fired = useRef(false);
  const clear = () => { window.clearTimeout(t.current); at.current = null; };
  useEffect(() => clear, []);
  if (!onHold) return {};
  return {
    onPointerDown: (e: RPointerEvent) => { if (e.pointerType === 'mouse' && e.button !== 0) return; fired.current = false; at.current = { x: e.clientX, y: e.clientY }; window.clearTimeout(t.current); t.current = window.setTimeout(() => { fired.current = true; at.current = null; onHold(); }, HOLD_MS); },
    onPointerMove: (e: RPointerEvent) => { const a = at.current; if (a && Math.hypot(e.clientX - a.x, e.clientY - a.y) > 10) clear(); },
    onPointerUp: clear, onPointerCancel: clear, onPointerLeave: clear,
    onClickCapture: (e: { stopPropagation: () => void; preventDefault: () => void }) => { if (fired.current) { fired.current = false; e.stopPropagation(); e.preventDefault(); } },
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
  };
}
// 비용 비교 페이지(2026-12-19 사용자 '프로그램 비교로 바로 안 넘어가게, 다른 개념이니 개별 페이지'): 가격표 위를 통째로 덮는 따로 된 화면 — 위 줄 '‹ 가격표' · '비용 비교', 안은 고른 조합의 비교(탭 고르기 없음), 닫으면(‹ · Esc) 보던 가격표 그대로(꽉 찬 화면이었으면 꽉 찬 화면)
/** 2026-12-19 사용자 '모든 페이지 이미지와 동일한 바탕색으로': 그림 가장자리 색의 평균 — 남는 자리를 그 색으로. */
export function edgeColor(im: HTMLImageElement): string | null {
  try {
    const w = 64, h = Math.max(8, Math.round(64 * im.naturalHeight / im.naturalWidth));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); if (!g) return null;
    g.drawImage(im, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    let r = 0, gg = 0, b = 0, n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x > 1 && x < w - 2 && y > 1 && y < h - 2) continue;
      const i = (y * w + x) * 4; r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++;
    }
    return n ? `rgb(${Math.round(r / n)}, ${Math.round(gg / n)}, ${Math.round(b / n)})` : null;
  } catch { return null; }
}

function CostPage({ start, pics, tall, onClose }: { start: CompareStart; pics: { label: string; image: PriceImage }[]; tall: boolean; onClose: () => void }) {
  const [k, setK] = useState(0), pic = pics[Math.min(k, pics.length - 1)];
  useEffect(() => { const on = (e: KeyboardEvent) => { if (!document.querySelector('.pc-pop, .pp-pop, .lf-pop, [role="dialog"]:not(.pb-costpage):not(.pb-full)')) {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); } else if (pics.length > 1 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.stopPropagation(); setK(v => (v + (e.key === 'ArrowRight' ? 1 : pics.length - 1)) % pics.length); } } };
    window.addEventListener('keydown', on, true); return () => window.removeEventListener('keydown', on, true); }, [onClose, pics.length]);
  // 만들어 둔 그림(2026-12-19 사용자 '상단 탭 없이 전체 화면으로'): 위 줄·알약 없이 그림만 화면 가득, 기기 전체 화면도 요청(이미 전체 화면이면 그대로, 닫을 때 이 화면이 켠 것만 끔) —
  // 그림을 누르거나 밀면 다음 구성(흑자 제거 ↔ 흑자 + CO₂ 제거), 오른쪽 아래 조용한 'N / M' · ×
  const own = useRef(false);
  useEffect(() => { if (!pic) return; const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    if (!d.fullscreenElement && !d.webkitFullscreenElement) { const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
      try { const r = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.(); own.current = true; if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => { own.current = false; }); } catch { own.current = false; } }
    return () => { if (!own.current) return; try { if (d.fullscreenElement) void d.exitFullscreen().catch(() => {}); else if (d.webkitFullscreenElement) d.webkitExitFullscreen?.(); } catch { /* */ } }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const at = useRef<{ x: number; y: number } | null>(null);
  const step = (n: number) => setK(v => (v + n + pics.length) % pics.length);
  // 흑자 집중 치료 비교 그림이면 등록된 흑자 크기별 금액·오른쪽 스페셜 토닝 금액을 받아 그림 위에서 바로 계산(2026-12-19 사용자)
  const lentigoPic = pics.some(x => /흑자 집중 치료/.test(x.image.name));
  const [progs, setProgs] = useState<ProgramData | null>(null);
  const [live, setLive] = useState<LiveState>(LIVE_START);
  const [ratio, setRatio] = useState(2980 / 2108);
  const [edge, setEdge] = useState<string | null>(null);
  useEffect(() => {
    // 2026-12-19 사용자 '전체 채워달라고': 시계 줄·홈 표시줄 자리까지 그림 바탕색으로(열려 있는 동안만)
    if (!edge) return;
    const html = document.documentElement, body = document.body;
    const meta = document.querySelector('meta[name="theme-color"]');
    const was = { h: html.style.background, b: body.style.background, m: meta?.getAttribute('content') ?? null };
    html.style.background = edge; body.style.background = edge; meta?.setAttribute('content', edge);
    return () => { html.style.background = was.h; body.style.background = was.b; if (meta && was.m != null) meta.setAttribute('content', was.m); };
  }, [edge]);
  useEffect(() => { if (lentigoPic) loadPrograms().then(setProgs, () => setProgs(null)); }, [lentigoPic]);
  const liveOf = (name: string) => {
    if (!progs || !/흑자 집중 치료/.test(name)) return null;
    const sizes = lentigoSizes(progs.programs);
    const m = start.members.find(x => !/흑자/.test(x.find));
    const p = m && pickProgram(progs.programs, m.find, start.doc);
    const t = p && toneOf(toneSets(progs.programs), p.id);
    const right = t ? tonePrice(t, { lentigo: true, co2: /CO₂|CO2/i.test(name) }) : null;
    return sizes.length && right != null && m ? { sizes, right, rightName: m.label } : null;
  };
  const lv = pic ? liveOf(pic.image.name) : null;
  if (pic) return createPortal(<div className="pb-costpage is-pic" role="dialog" aria-label="비용 비교" style={edge ? { background: edge } : undefined}
    onPointerDown={e => { at.current = { x: e.clientX, y: e.clientY }; }}
    onPointerUp={e => { const a = at.current; at.current = null; if (!a || pics.length < 2 || (e.target as HTMLElement).closest('button')) return; const mx = e.clientX - a.x, my = e.clientY - a.y;
      if (Math.abs(mx) > 50 && Math.abs(mx) > Math.abs(my) * 1.3) step(mx < 0 ? 1 : -1); else if (Math.abs(mx) < 10 && Math.abs(my) < 10) step(1); }}>
    <div className="pb-cost-stage" style={{ '--r': ratio } as CSSProperties}>
      <img key={pic.image.id + String(tall)} src={sideOf(pic.image, tall)} alt={pic.label || pic.image.name} draggable={false} onContextMenu={e => e.preventDefault()}
        onLoad={e => { const im = e.currentTarget; if (im.naturalWidth) { setRatio(im.naturalWidth / im.naturalHeight); setEdge(edgeColor(im)); } }} />
      {lv && <LentigoLive sizes={lv.sizes} right={lv.right} rightName={lv.rightName} state={live} onState={setLive} />}
    </div>
    <div className="pb-costpage-bar">{pics.length > 1 && <span>{k + 1} / {pics.length}</span>}<button type="button" aria-label="닫기" onClick={onClose}><X size={22} strokeWidth={1.6} /></button></div>
  </div>, document.body);
  return createPortal(<div className="pb-costpage" role="dialog" aria-label="비용 비교">
    <header><button type="button" onClick={onClose}><ChevronLeft size={20} />가격표</button><b>비용 비교</b><span /></header>
    <div className="pb-costpage-body"><ProgramCompare bare start={start} /></div>
  </div>, document.body);
}
// 비용 비교 고르기 창(2026-12-19 사용자 그림): 가운데 흰 카드 '비용 비교' + × · 아래 지금 프로그램 이름 한 번(한 프로그램 장만) · 줄마다 상대 이름(여러 프로그램 장은 조합 전체 이름) ›, 누르면 바로 비교 화면, ×·바깥은 가격표 그대로
function CostPick({ title, rows, onPick, onClose }: { title: string | null; rows: CostRow[]; onPick: (r: CostRow) => void; onClose: () => void }) {
  useEffect(() => { const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }; window.addEventListener('keydown', on, true); return () => window.removeEventListener('keydown', on, true); }, [onClose]);
  const down = useRef(false); // 길게 누른 손가락을 떼는 순간 창이 바로 닫히지 않게 — 배경에서 누르고 뗄 때만 닫음
  return createPortal(<>
    <div className="pb-tierback is-pop" aria-hidden onPointerDown={e => { e.stopPropagation(); down.current = true; }} onPointerUp={e => { e.stopPropagation(); if (down.current) onClose(); down.current = false; }} />
    <div className="pb-costpick" role="dialog" aria-modal="true" aria-label="비용 비교" onPointerDown={stop} onPointerUp={stop}>
      <header><div><b>비용 비교</b>{title && <small>{title}</small>}</div><button type="button" className="pb-tp-x" aria-label="닫기" onClick={onClose}><X size={26} strokeWidth={1.5} /></button></header>
      <ul>{rows.map((r, i) => <li key={i}><button type="button" onClick={() => onPick(r)}><span>{r.text}</span><ChevronRight size={22} strokeWidth={1.5} /></button></li>)}</ul>
    </div>
  </>, document.body);
}
// 선결제권 적용가 비교(2026-12-09 사용자): 가격 글자 상자(숫자 + '만원') 전체를 누르면 그 가격 바로 아래(아래 자리가 모자라면 위)에 작은 창 —
// 일반 결제 + 300·400·500만원권 금액과 절감액. 상자는 그림 비율이라 확대·회전에도 가격에 붙어 있음.
// 재시술 5% 할인가(2026-12-14 사용자 '여드름·색소·흉터·홍조는 재시술 5% 할인가도, 선불권과 재시술 구분'): 그 탭 가격표의 계산기 창에만 '재시술' 칸 — 금액 = 정가 × 0.95(원 아래 올림, 프로그램 비교 재등록과 같은 `rePrice`), 선결제권 할인과 겹쳐 계산하지 않음
export const RE_TABS = /여드름|색소|흉터|홍조|제모|스킨부스터/; // 2026-12-18 사용자: 제모·스킨부스터도(1회·부위 패키지·리프팅 고객가 빼고, tierCart reOk), 문신 제거는 재티켓팅 안 됨(선결제권만 — 위치 자료 폴더가 '색소'라 이름으로도 뺌)
// 2026-12-16 밤 사용자 그림 '선결제권 적용 금액 비교': 가격을 누르면 화면 가운데 창(뒤 화면은 흐리게) — 그 시술 한 줄로 시작,
// 줄마다 [1회 | 3회] 회수 바꾸기·금액·× 빼기, [+ 시술 추가]로 다른 시술을 검색·탭별로 더함(창은 아래로 늘어나고, 많아지면 목록만 밀어 봄 — 합계·할인 칸은 그대로).
// 정상가 합계 → 300·400·500만원권 세 칸(할인율 브라운 · 적용가 네이비 · 'N만원 절약' 회색, 얇은 세로선). 할인 제외 줄(이벤트가·제모 패키지·리프팅 고객가)은 할인 없이 그대로 더함.
// 재티켓팅 탭 시술이 있으면 아래 '재티켓팅' 한 줄(5%, 선결제권과 겹쳐 계산하지 않음). 바깥·× ·Esc로 닫힘. 이번 상담에만(저장 안 함).
const Won = ({ v, big = false }: { v: number; big?: boolean }) => <span className={`pb-tp-won${big ? ' is-big' : ''}`}><b>{manwon(v).replace('만원', '')}</b><i>만원</i></span>;
export function TierCompare({ spot, spots, cat = '', sheetName = '', catalog = [], re = false, onClose }: { spot: PriceSpot; spots: PriceSpot[]; cat?: string; sheetName?: string; catalog?: SpotSheet[]; re?: boolean; onClose: () => void }) {
  // '제모 패키지 할인' 장의 가격(2026-12-18 사용자 '정해진 2·3부위 패키지 기준은 없어, 부위는 내가 고르게'): 그 금액을 담지 않고 빈 제모 패키지 창 + 부위 추가부터
  const pkgSheet = /\d부위 패키지/.test(spot.label ?? '');
  const [items, setItems] = useState<CartItem[]>(() => pkgSheet ? [] : [itemFromSpot(spot, spots, cat, sheetName)]);
  const [adding, setAdding] = useState(pkgSheet);
  const [paying, setPaying] = useState(false);
  const [pay, setPay] = useState<{ bal: string; rate: PayRate; charge: number }>({ bal: '', rate: 0, charge: 0 }); // 결제 금액 화면 — 비교 화면을 오가도 그대로, 창을 닫으면 지움
  const all = useMemo(() => buildCatalog(catalog), [catalog]);
  const sum = cartTotals(items, re ? (c => RE_TABS.test(c) || c === cat) : undefined);
  const set = (i: number, f: (it: CartItem) => CartItem) => setItems(v => v.map((it, k) => k === i ? f(it) : it));
  const close = (e: RPointerEvent) => { e.stopPropagation(); onClose(); };
  useEffect(() => { const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); if (adding) { if (pkgSheet && !items.length) onClose(); else setAdding(false); } else if (paying) setPaying(false); else onClose(); } };
    window.addEventListener('keydown', on, true); return () => window.removeEventListener('keydown', on, true); }, [adding, paying, onClose, pkgSheet, items.length]);
  const title = re ? '할인 적용 금액 비교' : '선결제권 적용 금액 비교';
  const allBlocked = sum.disc === 0;
  const pkg = hairPkg(items);
  // 제모 부위 패키지 화면(2026-12-18 사용자 그림): 담은 시술이 모두 제모이고 패키지가 되면 — 제목 'N성 제모', 줄 이름은 부위만,
  // '+ 부위 추가' · 정상가 합계 작게 → 패키지 상자(이름 · 할인 · 금액) → [결제 금액 확인 ›]. 선결제권과 겹치지 않아 선결제권·재티켓팅 칸은 숨김.
  const hair = pkgSheet ? items.every(it => /제모/.test(it.cat)) : !!pkg && items.every(it => /제모/.test(it.cat));
  const hairTitle = '제모 패키지'; // 2026-12-18 사용자 '제목을 제모패키지로'
  // 패키지 화면의 '+ 부위 추가'는 패키지 부위만(2026-12-18 사용자 '인중·겨드랑이 제외하고 추가'): 제모 5회 가격, 겨드랑이·인중·입술 밑·패키지 장(할인 제외) 뺌
  const hairAll = useMemo(() => all.filter(it => /제모/.test(it.cat) && !it.blocked && !/겨드랑이|인중|입술|\d부위 패키지/.test(it.name))
    .filter(it => hairV5(it) >= 0), [all]);
  const partName = (n: string) => n.replace(/^(여성|남성)\s+/, '').replace(/\s*제모$/, '');
  const openPay = () => { if (pkg && pay.rate === 0) setPay(p => ({ ...p, rate: 'pkg' })); setPaying(true); };
  const node = <>
    <div className="pb-tierback is-pop" aria-hidden onPointerDown={stop} onPointerUp={close} />
    <div className={`pb-tierpop${adding ? ' is-adding' : ''}`} role="dialog" aria-modal="true" aria-label={title} onPointerDown={stop} onPointerUp={stop}>
      {paying ? <PayView items={items} pay={pay} setPay={setPay} reTab={c => RE_TABS.test(c) || (re && c === cat)} onBack={() => setPaying(false)} onClose={onClose} /> : <>
      {/* 2026-12-18 밤 사용자 그림: '+ 시술 추가 | 결제 금액 ›'는 제목 줄 오른쪽 글자 버튼(테두리 상자·정상가 합계 줄 없음 — 합계는 시술이 둘 이상일 때만 작은 줄) */}
      <header className="pb-tp-head"><b>{hair ? hairTitle : title}</b>
        {!hair && <span className="pb-tp-hacts"><button type="button" onClick={() => setAdding(true)}><Plus size={18} strokeWidth={1.6} />시술 추가</button><i aria-hidden />
          <button type="button" onClick={openPay}>결제 금액<ChevronRight size={18} strokeWidth={1.6} /></button></span>}
        <button type="button" className="pb-tp-x" aria-label="닫기" onClick={onClose}><X size={24} strokeWidth={1.6} /></button></header>
      <ul className="pb-tp-list">{items.map((it, i) => { const bases = itemBases(it), base = itemBase(it); return <li key={it.key + i} className="pb-tp-row">
        <div className="pb-tp-name"><b>{hair ? partName(it.name) : it.name}</b>{it.sub && <small>{it.sub}</small>}{it.blocked && !allBlocked && <em>선결제권 중복 할인 불가</em>}{re && !it.blocked && !reOk(it) && <em>재티켓팅 할인 불가</em>}</div>
        <div className="pb-tp-cnt">{it.variants.length > 1 && <div className="pb-tp-seg" role="group" aria-label="회수">{it.variants.map((v, k) =>
          <button key={v.label} type="button" aria-pressed={k === it.pick} onClick={() => set(i, x => ({ ...x, pick: k, basePick: 0 }))}>{v.n}회</button>)}</div>}</div>
        <Won v={itemPrice(it)} />
        {items.length > 1 ? <button type="button" className="pb-tp-del" aria-label={`${it.name} 빼기`} onClick={() => setItems(v => v.filter((_, k) => k !== i))}><X size={20} strokeWidth={1.6} /></button> : <span className="pb-tp-del" />}
        {bases.length > 0 && <div className="pb-tp-bases" role="group" aria-label="더하는 시술">{bases.map((x, k) =>
          <button key={x.label} type="button" aria-pressed={x === base} onClick={() => set(i, y => ({ ...y, basePick: k }))}>{x.label} <span>{manwon(x.price)}</span></button>)}</div>}
      </li>; })}</ul>
      {hair && (pkg || pkgSheet) ? <>
        <div className="pb-tp-sum pb-hp-sum"><button type="button" className="pb-hp-add" onClick={() => setAdding(true)}><Plus size={18} strokeWidth={1.8} />부위 추가</button>
          <span className="pb-hp-total">정상가 합계 <b>{manwon(sum.total)}</b></span></div>
        {pkg && <div className="pb-hp-box"><span className="pb-hp-lab"><b>{pkg.n}부위 패키지</b><em>{pkg.rate}% 할인</em></span><Won v={pkg.won} big /></div>}
        {items.length > 0 && <div className="pb-hp-foot"><button type="button" className="pb-hp-go" onClick={openPay}>결제 금액 확인<ChevronRight size={20} strokeWidth={1.8} /></button></div>}
      </> : <>
      {items.length > 1 && <div className="pb-tp-sum is-mini"><span className="pb-tp-total"><span>정상가 합계</span><Won v={sum.total} /></span></div>}
      {allBlocked ? <p className="pb-tp-no">선결제권 중복 할인 불가</p> : <>
        {pkg && <div className="pb-tp-re pb-tp-pkg"><span>{pkg.n}부위 패키지</span><em>{pkg.rate}% 할인</em><Won v={pkg.won} /><small>{manwon(pkg.save)} 절약</small></div>}
        <ul className="pb-tp-tiers">{sum.tiers.map(x => <li key={x.t}><span>{x.t}만원 <i>선결제권</i></span><em>{x.rate}% 할인</em><Won v={x.won} big /><small>{manwon(x.save)} 절약</small></li>)}</ul>
        {sum.re && !pkg && <div className="pb-tp-re"><span>재티켓팅</span><em>{RE_RATE}% 할인</em><Won v={sum.re.won} /><small>{manwon(sum.re.save)} 절약</small></div>}
      </>}
      </>}
      </>}
    </div>
    {adding && <AddSpot all={hair ? hairAll : all} only={hair} cat={cat} have={items.map(x => x.key)} onPick={it => { setItems(v => [...v, it]); setAdding(false); }} onClose={() => pkgSheet && !items.length ? onClose() : setAdding(false)} />}
  </>;
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}
// 결제 금액(2026-12-18 사용자): 비교 창 안에서 화면만 바뀜(‹ 비교로 돌아감). 시술 건수·합계 → 기존 선결제권 잔액(만원 입력, 기본 0) →
// 할인 하나(없음·5% 재등록·10/15/20% 선결제) → 추가 충전 하나(없음·300·400·500만원, 할인과 따로) → 할인 금액 · 선결제권 차감 · 시술 후 잔액 → 오늘 결제 금액(강조).
// 상담 계산만 — 저장하지 않음. 계산은 tierCart.payCalc(원 단위).
// 결제 금액 → '선결제권 잔액 계산'(2026-12-18 밤 사용자 그림): 선택 시술 · 기존 잔액 · 할인 적용 없음/10/15/20% · 추가 충전 → 할인 후 금액 · 선결제권 사용 · 추가 결제 금액.
// 재등록 5% 버튼은 그림에 없어 뺌(재티켓팅은 비교 화면 한 줄 그대로), 제모 부위 패키지가 되면 '없음' 옆에 패키지 할인 버튼. 계산은 payCalc 그대로.
// 선결제권 충전 하나로(2026-12-19 사용자 시안): 충전 금액 = 할인율 한 버튼 [없음][300만원 10% 할인][400만원 15%][500만원 20%] — 할인 적용 버튼·선결제권 사용 줄 없앰,
// '추가 결제 금액' → '오늘 결제 금액', 시술 후 잔액은 늘 보임. 없음 = 할인 없음(제모 부위 패키지가 되면 패키지 할인), 계산은 payCalc 그대로.
const CHARGES: [number, PayRate, string][] = [[0, 0, ''], [3000000, 300, '10% 할인'], [4000000, 400, '15% 할인'], [5000000, 500, '20% 할인']];
export function PayView({ items, pay, setPay, reTab, onBack, onClose }: { items: CartItem[]; pay: { bal: string; rate: PayRate; charge: number }; setPay: (f: (p: { bal: string; rate: PayRate; charge: number }) => { bal: string; rate: PayRate; charge: number }) => void; reTab: (c: string) => boolean; onBack: () => void; onClose: () => void }) {
  const bal = Math.round((Number(pay.bal.replace(/[^\d.]/g, '')) || 0) * 10000);
  const pkg = hairPkg(items);
  const charge = CHARGES.some(([v]) => v === pay.charge) ? pay.charge : 0;
  const rate: PayRate = charge ? CHARGES.find(([v]) => v === charge)![1] : pkg ? 'pkg' : 0;
  const r = payCalc(items, rate, bal, charge, reTab);
  const pct = rate === 'pkg' ? `패키지 ${pkg!.rate}%` : rate === 300 ? '10%' : rate === 400 ? '15%' : rate === 500 ? '20%' : '';
  return <>
    <header className="pb-tp-head pb-pay-head">
      <button type="button" className="pb-pay-back" aria-label="비교로 돌아가기" onClick={onBack}><ChevronLeft size={26} strokeWidth={1.8} /></button>
      <b>선결제권 잔액 계산</b>
      <button type="button" className="pb-tp-x" aria-label="닫기" onClick={onClose}><X size={24} strokeWidth={1.6} /></button>
    </header>
    <div className="pb-pay is-lean">
      <div className="pb-pay-row"><span className="pb-pay-lab">선택 시술 {items.length}건</span><Won v={r.total} big /></div>
      <label className="pb-pay-row"><span className="pb-pay-lab is-thin">기존 잔액</span><span className="pb-pay-in"><input inputMode="decimal" value={pay.bal} placeholder="0" aria-label="기존 잔액(만원)" onChange={e => { const v = e.target.value.replace(/[^\d.]/g, ''); setPay(p => ({ ...p, bal: v })); }} /><i>만원</i></span></label>
      <div className="pb-pay-row"><span className="pb-pay-lab is-thin">선결제권 충전</span>
        <div className="pb-pay-seg" role="group" aria-label="선결제권 충전">{CHARGES.map(([v, k, d]) => <button key={v} type="button" aria-pressed={charge === v} onClick={() => setPay(p => ({ ...p, charge: v, rate: k }))}>{v ? <>{v / 10000}만원<small>{d}</small></> : '없음'}</button>)}</div></div>
      <div className="pb-pay-sums">
        <div className="pb-pay-line"><span>할인 후 금액{pct ? ` (${pct})` : ''}</span><Won v={r.after} /></div>
        <div className="pb-pay-line"><span>시술 후 잔액</span>{r.remain ? <Won v={r.remain} /> : <span className="pb-tp-won"><b>0</b><i>원</i></span>}</div>
      </div>
      <div className="pb-pay-final"><span>오늘 결제 금액</span>{r.today ? <Won v={r.today} big /> : <span className="pb-tp-won is-big"><b>0</b><i>원</i></span>}</div>
    </div>
  </>;
}
// 시술 추가: 시술명 검색 + 탭(카테고리) 알약 → 목록(이름 · 작은 글자 · 금액), 누르면 바로 더함(회수는 더한 줄에서 바꿈)
// 시술 추가(2026-12-16 밤 사용자): 검색 → [프로그램 | 개별 시술] → 그 탭의 카테고리 알약 → 시술 목록(목록만 밀어 봄).
// 가격이 하나인 시술은 누르면 바로 더함, 부위·회차·제품·원장님별 가격이 있으면 › → 바로 아래 연한 회청색 칸(하나만 펼침)에서 금액을 눌러 더함.
// 제모 패키지 '부위 추가'(2026-12-18 사용자 '1회 기준 가격으로 보여 주고, 고르면 패키지니까 5회 가격'): 목록엔 1회 가격, 담을 땐 5회
const hairV5 = (it: CartItem) => it.variants.findIndex(v => v.n === 5 || /(^|[^\d])5회/.test(v.label));
const hairV1 = (it: CartItem) => { const i = it.variants.findIndex(v => v.n === 1 || /(^|[^\d])1회/.test(v.label)); return i < 0 ? hairV5(it) : i; };
function AddSpot({ all, cat, have, onPick, onClose, only = false }: { all: CartItem[]; cat: string; have: string[]; onPick: (it: CartItem) => void; onClose: () => void; only?: boolean }) {
  const groups = useMemo(() => groupCatalog(all), [all]);
  const catsOf = (t: CartTab) => t === 'program' ? PROGRAM_CATS : SINGLE_CATS;
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<CartTab>('program');
  const [c, setC] = useState(() => { const cs = catsOf('program'); return cs.includes(cat) ? cat : cs[0] ?? ''; });
  const [open, setOpen] = useState('');
  const pickTab = (t: CartTab) => { setTab(t); setOpen(''); const cs = catsOf(t); setC(cs.includes(c) ? c : cs[0] ?? ''); };
  const list = groups.filter(g => q.trim() ? matchGroup(g, q) : only || (g.tab === tab && g.cat === c)); // only = 제모 패키지 부위만(탭·카테고리 없이 한 목록)
  const add = (it: CartItem, k: number) => onPick({ ...it, pick: k, basePick: 0 });
  return <div className="pb-tp-pick" role="dialog" aria-label={only ? '부위 추가' : '시술 추가'} onPointerDown={stop} onPointerUp={stop}>
    <header className="pb-tp-head"><b>{only ? '부위 추가' : '시술 추가'}</b><button type="button" className="pb-tp-x" aria-label="닫기" onClick={onClose}><X size={24} strokeWidth={1.6} /></button></header>
    <input className="pb-tp-search" type="search" value={q} placeholder="시술명 검색" aria-label="시술명 검색" onChange={e => { setQ(e.target.value); setOpen(''); }} />
    {!q.trim() && !only && <>
      <div className="pb-tp-tabs" role="tablist">{(['program', 'single'] as CartTab[]).map(t => <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => pickTab(t)}>{t === 'program' ? '프로그램' : '개별 시술'}</button>)}</div>
      <div className="pb-tp-cats" role="tablist">{catsOf(tab).map(x => <button key={x} type="button" role="tab" aria-selected={x === c} onClick={() => { setC(x); setOpen(''); }}>{x}</button>)}</div>
    </>}
    <ul className="pb-tp-opts">{list.length ? list.map(g => { const one = only ? g.parts.length === 1 : groupSingle(g), it0 = g.parts[0], on = one && have.includes(it0.key) && !/각각/.test(it0.name), isOpen = open === g.key;
      return <li key={g.key} className={isOpen ? 'is-open' : ''}>
        <button type="button" disabled={on} aria-expanded={one ? undefined : isOpen} onClick={() => one ? add(it0, only ? hairV5(it0) : 0) : setOpen(isOpen ? '' : g.key)}>
          <span className="pb-tp-name"><b>{g.name}</b>{q.trim() ? <small>{g.cat}</small> : one && it0.sub ? <small>{it0.sub}</small> : null}{one && it0.blocked && <em>선결제권 중복 할인 불가</em>}</span>
          <span className="pb-tp-optp">{(() => { const b = one ? it0 : g.parts.find(p => !p.sub); return b ? <Won v={b.variants[only ? hairV1(b) : 0].price} /> : null; })()}</span>
          {one ? on ? <Check size={18} /> : <span /> : <ChevronDown size={20} strokeWidth={1.6} className="pb-tp-chev" />}
        </button>
        {isOpen && <div className="pb-tp-acc">{g.parts.map(it => { const got = have.includes(it.key) && !/각각/.test(it.name); return <div key={it.key} className="pb-tp-accrow">
          <span className="pb-tp-acclab">{it.sub || '기본'}{it.blocked && <em>선결제권 중복 할인 불가</em>}</span>
          <span className="pb-tp-accp">{only ? <button type="button" disabled={got} onClick={() => add(it, hairV5(it))}><Won v={it.variants[hairV1(it)].price} /></button> : it.variants.map((v, k) => <button key={v.label} type="button" disabled={got} onClick={() => add(it, k)}>{v.n != null && <small>{v.n}회</small>}<Won v={v.price} /></button>)}</span>
          <span />
        </div>; })}</div>}
      </li>; }) : <li className="pb-tp-empty">기록 없음</li>}</ul>
  </div>;
}
// 표 한 장 보기(2026-12-15 사용자 보톡스 '가격마다 계산기가 있으면 너무 지저분'): 표 머리 옆 계산기 하나 → 그 표 전체를 선결제권 적용가로.
// 300·400·500만원권 알약으로 바꿔 보고(처음 300), 칸은 그림과 같은 순서(뉴럭스 국산 · 제오민 수입). 정가는 뒤 그림에 그대로 있으니 적용가만.
export function TierTable({ spot, onClose }: { spot: PriceSpot; onClose: () => void }) {
  const table = spot.table!;
  const [t, setT] = useState(0);
  const below = spot.y1 < 0.62, right = (spot.x0 + spot.x1) / 2 > 0.5;
  const style: CSSProperties = { ...(below ? { top: `calc(${spot.y1 * 100}% + 6px)` } : { bottom: `calc(${(1 - spot.y0) * 100}% + 6px)` }), ...(right ? { right: `max(2%, ${(1 - spot.x1) * 100}%)` } : { left: `max(2%, ${spot.x0 * 100}%)` }) };
  const rate = tierPrices(1000000)[t].rate;
  return <div className="pb-tiercmp pb-tiertable" role="dialog" aria-label={`${spot.label} 선결제권 적용가`} style={style} onPointerDown={stop} onPointerUp={stop}>
    <header><b>선결제권 적용가</b><button type="button" aria-label="닫기" onClick={onClose}><X size={18} /></button></header>
    <div className="pb-tiertable-tiers" role="group" aria-label="선결제권">{TIERS.map((x, i) =>
      <button key={x} type="button" aria-pressed={i === t} className={i === t ? 'is-on' : ''} onClick={() => setT(i)}>{x}만원권</button>)}</div>
    <table>
      <thead><tr><th>{spot.label}<small>{rate}% 할인</small></th>{table.cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{table.rows.map(r => <tr key={r.label}><th>{r.label}</th>{r.prices.map((v, k) => <td key={k}>{manwon(tierPrices(v)[t].won)}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}
// 추가 금액 가격의 더하는 가격들(같은 그림, 이름으로) — 할인 제외로 빠진 것은 없음
const basesOf = (spots: PriceSpot[], sp: PriceSpot) => (sp.base ?? []).map(l => spots.find(o => o.label === l && !o.base)).filter((o): o is PriceSpot => !!o);

// 순서지 프린트(2026-11-27 사용자 '순서지 이미지를 프로그램에 맞게 프린트'): 그림을 고르면 그 그림만 A4 한 장 그대로 인쇄(화면의 다른 것은 인쇄 안 함)
function SheetPrint({ sheets, loading, pending, onAdd, onRemove }: { sheets: PriceImage[]; loading: boolean; pending: boolean; onAdd: () => void; onRemove: (image: PriceImage) => void }) {
  const [pickId, setPickId] = useState('');
  const [printing, setPrinting] = useState<PriceImage | null>(null);
  const chosen = sheets.find(x => x.id === pickId) ?? sheets[0];
  useEffect(() => { const done = () => setPrinting(null); window.addEventListener('afterprint', done); return () => window.removeEventListener('afterprint', done); }, []);
  // 홈 화면 앱은 아이패드가 인쇄 창(window.print)을 막아 버튼이 안 눌리는 것처럼 보임(2026-12-15 사용자 '프린트 안 눌려')
  // → 그 순서지 한 장을 PDF로 만들고, 다 되면 [공유·프린트]를 한 번 더 눌러 공유 창(프린트 · 파일에 저장) — 월말보고 PDF와 같은 방식
  const [pdf, setPdf] = useState<{ id: string; st: 'making' | 'ready' | 'fail'; blob?: Blob } | null>(null);
  const print = async () => {
    if (!chosen) return;
    if (!isHomeScreenApp()) { setPrinting(chosen); return; }
    const id = chosen.id; setPdf({ id, st: 'making' });
    try { const blob = await imagePdf(chosen.src); setPdf(p => p?.id === id ? { id, st: 'ready', blob } : p); }
    catch { setPdf(p => p?.id === id ? { id, st: 'fail' } : p); }
  };
  const ready = pdf?.st === 'ready' && pdf.id === chosen?.id && pdf.blob;
  return <div className="pb-sheets">
    <div className="pb-sheet-bar">
      <button type="button" className="pb-sheet-add" disabled={pending} onClick={onAdd}><Plus size={15} />순서지 추가</button>
      {ready
        ? <button type="button" className="pb-sheet-print" onClick={() => sharePdf(pdf!.blob!, `${chosen!.name}.pdf`)}><Printer size={16} />공유·프린트</button>
        : <button type="button" className="pb-sheet-print" disabled={!chosen || (pdf?.st === 'making' && pdf.id === chosen?.id)} onClick={print}><Printer size={16} />{pdf?.st === 'making' && pdf.id === chosen?.id ? '준비 중…' : pdf?.st === 'fail' && pdf.id === chosen?.id ? '다시 프린트' : '프린트'}</button>}
    </div>
    {sheets.length ? <div className="pb-sheet-grid">
      {sheets.map(x => <div key={x.id} className={`pb-sheet${x.id === chosen?.id ? ' is-on' : ''}`}>
        <button type="button" className="pb-sheet-pick" aria-pressed={x.id === chosen?.id} onClick={() => setPickId(x.id)}><img src={x.src} alt="" loading="lazy" /><b>{x.name}</b></button>
        <button type="button" className="pb-sheet-del" aria-label={`${x.name} 삭제`} onClick={() => onRemove(x)}><Trash2 size={14} /></button>
      </div>)}
    </div> : <div className="pb-empty">{loading ? <LoadingBox label="순서지 불러오는 중…" /> : '순서지 없음'}</div>}
    {printing && createPortal(<div className="pb-print-root"><img src={printing.src} alt={printing.name} onLoad={() => window.setTimeout(() => window.print(), 50)} /></div>, document.body)}
  </div>;
}

// 주차 창(2026-12-02): 지금 화면 위에 덮어 보이고 닫으면 하던 화면 그대로 — 여러 장이면 ‹ › · 밀기, Esc·바깥 누르기 닫힘.
function WeeksView({ label, images, start = 0, tall, canEdit, pending, onAdd, onRemove, onClose }: { label: string; images: PriceImage[]; start?: number; tall: boolean; canEdit: boolean; pending: boolean; onAdd: () => void; onRemove: (image: PriceImage) => void; onClose: () => void }) {
  const [n, setN] = useState(start);
  const i = Math.min(n, Math.max(0, images.length - 1)), image = images[i];
  const x0 = useRef<number | null>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowRight') setN(v => Math.min(images.length - 1, v + 1)); if (e.key === 'ArrowLeft') setN(v => Math.max(0, v - 1)); };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, [images.length, onClose]);
  return createPortal(<div className="pb-weeks-back" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="pb-weeks-card" role="dialog" aria-label={`${label} 주차`}>
      <div className="pb-weeks-bar">
        <b>{image ? image.name : label} 주차{images.length > 1 && <span>{i + 1} / {images.length}</span>}</b>
        {canEdit && <button type="button" className="pb-weeks-tool" disabled={pending} onClick={onAdd}><Plus size={15} />추가</button>}
        {canEdit && image && <button type="button" className="pb-weeks-tool" aria-label={`${image.name} 삭제`} disabled={pending} onClick={() => onRemove(image)}><Trash2 size={15} /></button>}
        <button type="button" className="pb-weeks-close" onClick={onClose}>닫기</button>
      </div>
      {image ? <div className="pb-weeks-stage" onPointerDown={e => { x0.current = e.clientX; }} onPointerUp={e => { const s = x0.current; x0.current = null; if (s == null) return; const d = e.clientX - s; if (Math.abs(d) > 50) setN(Math.max(0, Math.min(images.length - 1, i + (d < 0 ? 1 : -1)))); }}>
        <img key={image.id} src={sideOf(image, tall)} alt={image.name} draggable={false} />
        {images.length > 1 && <>
          <button type="button" className="pb-float pb-nav is-prev" aria-label="이전" disabled={i === 0} onClick={() => setN(i - 1)}><ChevronLeft size={22} /></button>
          <button type="button" className="pb-float pb-nav is-next" aria-label="다음" disabled={i >= images.length - 1} onClick={() => setN(i + 1)}><ChevronRight size={22} /></button>
        </>}
      </div> : <div className="pb-empty">기록 없음</div>}
    </div>
  </div>, document.body);
}

// 설명 그림 창(2026-12-07 사용자): 지금 화면 위에 꽉 차게 덮고, 위 왼쪽 묶음 알약(둘 이상일 때) · 위 오른쪽 'N / M · 펜 · 닫기'.
// 그림을 누르면 같은 묶음의 다음 장(마지막이면 처음 — 전·후 번갈아), 밀기·‹ ›도 됨. 펜은 저장 안 함(장을 넘기거나 닫으면 지움).
function PicsView({ label, groups, start, tall, canEdit, pending, onAdd, onRemove, onClose }: { label: string; groups: PicGroup[]; start: number; tall: boolean; canEdit: boolean; pending: boolean; onAdd: () => void; onRemove: (image: PriceImage) => void; onClose: () => void }) {
  const [g, setG] = useState(start), [n, setN] = useState(0);
  const group = groups[Math.min(g, Math.max(0, groups.length - 1))], list = group?.images ?? [];
  const i = Math.min(n, Math.max(0, list.length - 1)), image = list[i];
  const [tool, setTool] = useState<InkTool | null>(null), [ink, setInk] = useState<Stroke[]>([]), [ratio, setRatio] = useState(0.75);
  const stage = useRef<HTMLDivElement>(null), x0 = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { setInk([]); }, [image?.id, tall]);
  const step = (d: number) => list.length > 1 && setN(v => (Math.min(v, list.length - 1) + d + list.length) % list.length);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, [list.length, onClose]);
  useEffect(() => { for (const x of list) { const im = new Image(); im.src = sideOf(x, tall); } }, [group?.label, tall]);
  return createPortal(<div className="pb-pics" role="dialog" aria-label={`${label} 설명 그림`}>
    {groups.length > 1 && !tool && <nav className="pb-pics-groups" aria-label="설명 그림">{groups.map((x, k) => <button key={x.label} type="button" aria-pressed={k === g} onClick={() => { setG(k); setN(0); }}>{x.label}</button>)}</nav>}
    {tool ? <div className="pb-full-bar is-pen" role="toolbar" aria-label="펜">
      {INK_COLORS.map(([c, nm]) => <button key={c} type="button" aria-label={nm} aria-pressed={tool.kind === 'pen' && tool.color === c} className="pb-pen-color" style={{ color: c }} onClick={() => setTool({ kind: 'pen', color: c })}><i /></button>)}
      <button type="button" aria-label="지우개" aria-pressed={tool.kind === 'erase'} onClick={() => setTool({ kind: 'erase' })}><Eraser size={17} /></button>
      <button type="button" aria-label="되돌리기" disabled={!ink.length} onClick={() => setInk(v => v.slice(0, -1))}><Undo2 size={17} /></button>
      <button type="button" className="pb-full-txt" disabled={!ink.length} onClick={() => setInk([])}>지우기</button>
      <button type="button" className="pb-full-txt is-strong" onClick={() => setTool(null)}>완료</button>
    </div> : <div className="pb-full-bar">{list.length > 1 && <span>{i + 1} / {list.length}</span>}
      {image && <button type="button" aria-label="펜" onClick={() => setTool({ kind: 'pen', color: INK_COLORS[2][0] })}><PenLine size={17} /></button>}
      {canEdit && <button type="button" aria-label="설명 그림 추가" disabled={pending} onClick={onAdd}><Plus size={17} /></button>}
      {canEdit && image && <button type="button" aria-label={`${image.name} 삭제`} disabled={pending} onClick={() => onRemove(image)}><Trash2 size={16} /></button>}
      <button type="button" className="pb-full-txt is-strong" onClick={onClose}>닫기</button></div>}
    {image ? <div ref={stage} className="pb-pics-stage"
      onPointerDown={e => { if (!tool) x0.current = { x: e.clientX, y: e.clientY }; }}
      onPointerUp={e => { const s = x0.current; x0.current = null; if (!s || tool) return; const dx = e.clientX - s.x, dy = e.clientY - s.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1); else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && (e.target as HTMLElement).closest('.pb-pics-box')) step(1); }}>
      <div className="pb-pics-box">
        <img key={image.id + String(tall)} src={sideOf(image, tall)} alt={image.name} draggable={false} onLoad={e => { const im = e.currentTarget; if (im.naturalWidth) setRatio(im.naturalHeight / im.naturalWidth); }} />
        {(tool || ink.length > 0) && <InkLayer strokes={ink} tool={tool} onChange={setInk} scroller={() => stage.current} vb={[NOTE_W, Math.round(NOTE_W * ratio)]} />}
      </div>
      {list.length > 1 && <>
        <button type="button" className="pb-float pb-nav is-prev" aria-label="이전" onClick={() => step(-1)}><ChevronLeft size={22} /></button>
        <button type="button" className="pb-float pb-nav is-next" aria-label="다음" onClick={() => step(1)}><ChevronRight size={22} /></button>
      </>}
    </div> : <div className="pb-empty">기록 없음</div>}
  </div>, document.body);
}
