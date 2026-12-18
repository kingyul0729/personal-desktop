// 금액 계산 '단가표' 탭(2026-11-29 사용자 시안): 1회 정상가마다 3회·5회 회당 할인가(만원, 부가세 포함).
// 공개 저장소라 숫자는 코드에 두지 않고 팀 공용 D1(INV_DB)에 한 줄 JSON으로 둔다 — Claude가 만든
// {format:'dachaeum-unit-prices', rows:[{unit, p3, p5}]} 파일을 화면에서 올리면 통째로 바뀐다.
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const ready = new WeakSet();
async function ensure(db) {
  if (ready.has(db)) return;
  await db.exec('CREATE TABLE IF NOT EXISTS calc_unit_prices (id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated_by TEXT, updated_at INTEGER)');
  ready.add(db);
}
const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 100000 ? Math.round(n * 10000) / 10000 : null; };
export function cleanUnitRows(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 60) return null;
  const rows = [];
  for (const r of raw) {
    const unit = num(r?.unit), p3 = num(r?.p3), p5 = num(r?.p5);
    if (unit === null || p3 === null || p5 === null) return null;
    if (rows.some(x => x.unit === unit)) return null;
    rows.push({ unit, p3, p5 });
  }
  return rows.sort((a, b) => a.unit - b.unit);
}
export const DISC_DEFAULT = [154, 165, 176, 99];
export function cleanDiscAmounts(raw) {
  if (!Array.isArray(raw) || raw.length > 40) return null;
  const out = [];
  for (const v of raw) { const n = num(v); if (n === null) return null; if (!out.includes(n)) out.push(n); }
  return out;
}
// 선결제가 위치(2026-12-09 사용자): 가격표 그림마다 가격 글자 상자(숫자 + '만원' 전체, 그림 폭·높이 비율 x0·y0·x1·y1)와 정가(원)·이름 —
// 그림이라 위치를 알 수 없어 Claude가 가격표 PDF에서 뽑은 파일을 올림. 그 상자 전체가 투명한 터치 영역(같은 날 사용자 '가격 숫자와 만원 단위 전체를
// 하나의 터치 영역으로'). 예전 파일의 점 {x, y}(글자 오른쪽 끝·가운데)는 그 왼쪽 가격 폭만큼의 상자로 바꿔 받음. 같은 표 id 3, 올리면 통째로 바뀜.
const rel = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 1 ? Math.round(n * 10000) / 10000 : null; };
const text = (v, max) => typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null;
function spotBox(p) {
  if (p?.x0 != null || p?.x1 != null) {
    const x0 = rel(p.x0), y0 = rel(p.y0), x1 = rel(p.x1), y1 = rel(p.y1);
    if ([x0, y0, x1, y1].includes(null) || x1 - x0 < 0.005 || y1 - y0 < 0.005 || x1 - x0 > 0.5 || y1 - y0 > 0.3) return null;
    return { x0, y0, x1, y1 };
  }
  const x = rel(p?.x), y = rel(p?.y);
  if (x === null || y === null) return null;
  const r = n => Math.round(n * 10000) / 10000;
  return { x0: r(Math.max(0, x - 0.09)), y0: r(Math.max(0, y - 0.033)), x1: x, y1: r(Math.min(1, y + 0.033)) };
}
export function cleanPriceSpots(raw) {
  if (!Array.isArray(raw) || raw.length > 300) return null;
  const sheets = [];
  for (const s of raw) {
    const folder = text(s?.folder, 60), name = text(s?.name, 100);
    if (!folder || !name || !Array.isArray(s.spots) || !s.spots.length || s.spots.length > 60) return null; // 1회 시술 단가표 한 장 31곳(2026-12-16)
    const spots = [];
    for (const p of s.spots) {
      const box = spotBox(p), price = Number(p?.price), label = text(p?.label, 100);
      if (!box || !label || !Number.isInteger(price) || price <= 0 || price > 100000000) return null;
      // 추가 금액(2026-12-09 사용자 흉터 '양볼 시술 시 추가'): base = 같은 그림에서 더해지는 가격 이름들 — 누르면 그 가격 + 추가 금액에 할인
      let base;
      if (p.base != null) {
        if (!Array.isArray(p.base) || !p.base.length || p.base.length > 6) return null;
        base = p.base.map(b => text(b, 100));
        if (base.includes(null)) return null;
      }
      // 표 한 장 보기(2026-12-15 사용자 보톡스): 계산기 하나 → 그 표 전체의 선결제권 적용가. cols 1~4칸, rows 1~20줄, 줄마다 칸 수만큼 정가(원)
      let table;
      if (p.table != null) {
        const cols = Array.isArray(p.table.cols) && p.table.cols.length >= 1 && p.table.cols.length <= 4 ? p.table.cols.map(c => text(c, 30)) : null;
        const rows = Array.isArray(p.table.rows) && p.table.rows.length >= 1 && p.table.rows.length <= 20 ? p.table.rows : null;
        if (!cols || cols.includes(null) || !rows) return null;
        table = { cols, rows: [] };
        for (const r of rows) {
          const rl = text(r?.label, 100), ps = Array.isArray(r?.prices) ? r.prices.map(Number) : null;
          if (!rl || !ps || ps.length !== cols.length || ps.some(v => !Number.isInteger(v) || v <= 0 || v > 100000000)) return null;
          table.rows.push({ label: rl, prices: ps });
        }
      }
      const group = p.group == null ? null : text(p.group, 20); // 시술 추가 창 카테고리(2026-12-16 1회 시술 단가표)
      if (p.group != null && !group) return null;
      spots.push({ ...box, price, label, ...(base ? { base } : {}), ...(table ? { table } : {}), ...(group ? { group } : {}) });
    }
    // grid = 그림 64×90 회색 칸 값(base64) — 앱 가격표 이름이 달라도 그림으로 짝
    let grid;
    if (s.grid != null) { if (typeof s.grid !== 'string' || !/^[A-Za-z0-9+/]{7680}$/.test(s.grid)) return null; grid = s.grid; }
    if (sheets.some(o => o.folder === folder && o.name === name && o.grid === grid)) return null; // 같은 이름 가로·세로 두 장은 그림(grid)으로 갈림
    if (spots.some(p => p.base?.some(b => !spots.some(o => o !== p && o.label === b && !o.base)))) return null;
    sheets.push({ folder, name, spots, ...(grid ? { grid } : {}) });
  }
  return sheets;
}
// 가격표 장마다 연결한 비용 비교(2026-12-19 사용자): 프로그램(key·label·cat·find) · 조합(keys 2~3개, label) · 장(folder·sheet·keys)
export function cleanComparePairs(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const str = (v, n) => (typeof v === 'string' && v.trim() && v.trim().length <= n ? v.trim() : null);
  const { programs, combos, sheets } = raw;
  if (!Array.isArray(programs) || !Array.isArray(combos) || !Array.isArray(sheets) || programs.length > 200 || combos.length > 300 || sheets.length > 300) return null;
  const P = [], keys = new Set();
  for (const p of programs) {
    const key = str(p?.key, 40), label = str(p?.label, 100), cat = str(p?.cat, 100), find = str(p?.find, 100);
    if (!key || !label || !cat || !find || keys.has(key)) return null;
    keys.add(key); P.push({ key, label, cat, find });
  }
  const keyList = (v, min, max) => (Array.isArray(v) && v.length >= min && v.length <= max && v.every(k => keys.has(k)) && new Set(v).size === v.length ? [...v] : null);
  const C = [];
  for (const c of combos) {
    const ks = keyList(c?.keys, 2, 3);
    if (!ks) return null;
    const label = c.label == null || c.label === '' ? null : str(c.label, 60);
    if (c.label != null && c.label !== '' && !label) return null;
    // 만들어 둔 비교 그림(2026-12-19 사용자 '만들어둔 화면 비교 페이지, 이미지처럼 그대로') — 숨은 가격표 탭 '비용 비교'의 그림 이름, 둘 이상이면 고르는 이름표
    let imgs = null;
    if (c.images != null) {
      if (!Array.isArray(c.images) || c.images.length > 6) return null;
      imgs = [];
      for (const m of c.images) { const name = str(m?.name, 100), lab = m?.label == null || m.label === '' ? null : str(m.label, 40); if (!name || (m?.label != null && m.label !== '' && !lab)) return null; imgs.push(lab ? { name, label: lab } : { name }); }
    }
    C.push({ keys: ks, ...(label ? { label } : {}), ...(imgs && imgs.length ? { images: imgs } : {}) });
  }
  const S = [];
  for (const x of sheets) {
    const folder = str(x?.folder, 100), sheet = str(x?.sheet, 100), ks = keyList(x?.keys, 1, 10);
    if (!folder || !sheet || !ks) return null;
    S.push({ folder, sheet, keys: ks });
  }
  return { programs: P, combos: C, sheets: S };
}

export async function handleUnitPrices(request, env, owner) {
  const db = env.INV_DB;
  if (!db) return json({ error: '저장소가 연결되지 않았습니다.' }, 503);
  await ensure(db);
  if (new URL(request.url).searchParams.get('kind') === 'pairs') { // 비용 비교 짝 — 같은 표 id 4(새 표 없음)
    if (request.method === 'GET') {
      const row = await db.prepare('SELECT data FROM calc_unit_prices WHERE id = 4').first();
      const data = row ? JSON.parse(row.data) : null;
      return json({ data: data && !Array.isArray(data) ? data : { programs: [], combos: [], sheets: [] } });
    }
    if (request.method !== 'POST') return json({ error: '요청한 기능을 찾을 수 없습니다.' }, 404);
    const body = await request.json().catch(() => null);
    if (body?.format !== 'dachaeum-compare-pairs') return json({ error: '비용 비교 파일이 아닙니다.' }, 400);
    const pairs = cleanComparePairs(body);
    if (!pairs) return json({ error: '비용 비교 목록을 확인할 수 없습니다.' }, 400);
    await db.prepare('INSERT INTO calc_unit_prices (id, data, updated_by, updated_at) VALUES (4, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .bind(JSON.stringify(pairs), owner || null, Date.now()).run();
    return json({ data: pairs });
  }
  if (new URL(request.url).searchParams.get('kind') === 'spots') {
    if (request.method === 'GET') {
      const row = await db.prepare('SELECT data FROM calc_unit_prices WHERE id = 3').first();
      return json({ sheets: row ? JSON.parse(row.data) : [] });
    }
    if (request.method !== 'POST') return json({ error: '요청한 기능을 찾을 수 없습니다.' }, 404);
    const body = await request.json().catch(() => null);
    if (body?.format !== 'dachaeum-price-spots') return json({ error: '선결제가 위치 파일이 아닙니다.' }, 400);
    const sheets = cleanPriceSpots(body.sheets);
    if (!sheets) return json({ error: '가격 위치를 확인할 수 없습니다.' }, 400);
    await db.prepare('INSERT INTO calc_unit_prices (id, data, updated_by, updated_at) VALUES (3, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .bind(JSON.stringify(sheets), owner || null, Date.now()).run();
    return json({ sheets });
  }
  // 할인 적용가 탭의 자주 쓰는 금액(2026-11-29 사용자): 같은 표 id 2에 만원 목록 한 줄.
  if (new URL(request.url).searchParams.get('kind') === 'disc') {
    if (request.method === 'GET') {
      const row = await db.prepare('SELECT data FROM calc_unit_prices WHERE id = 2').first();
      if (!row) {
        // 처음 한 번만 기본 금액(2026-11-29 사용자 '일단 기본 넣어줘') — 지운 뒤에는 다시 넣지 않음(줄이 남아 있으니).
        await db.prepare('INSERT OR IGNORE INTO calc_unit_prices (id, data, updated_by, updated_at) VALUES (2, ?, ?, ?)').bind(JSON.stringify(DISC_DEFAULT), 'system', Date.now()).run();
        return json({ amounts: DISC_DEFAULT });
      }
      return json({ amounts: JSON.parse(row.data) });
    }
    if (request.method !== 'POST') return json({ error: '요청한 기능을 찾을 수 없습니다.' }, 404);
    const body = await request.json().catch(() => null);
    const amounts = cleanDiscAmounts(body?.amounts);
    if (!amounts) return json({ error: '금액을 확인할 수 없습니다.' }, 400);
    await db.prepare('INSERT INTO calc_unit_prices (id, data, updated_by, updated_at) VALUES (2, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .bind(JSON.stringify(amounts), owner || null, Date.now()).run();
    return json({ amounts });
  }
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT data FROM calc_unit_prices WHERE id = 1').first();
    return json({ rows: row ? JSON.parse(row.data) : [] });
  }
  if (request.method !== 'POST') return json({ error: '요청한 기능을 찾을 수 없습니다.' }, 404);
  const body = await request.json().catch(() => null);
  if (body?.format !== 'dachaeum-unit-prices') return json({ error: '단가표 파일이 아닙니다.' }, 400);
  const rows = cleanUnitRows(body.rows);
  if (!rows) return json({ error: '단가표 숫자를 확인할 수 없습니다.' }, 400);
  await db.prepare('INSERT INTO calc_unit_prices (id, data, updated_by, updated_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .bind(JSON.stringify(rows), owner || null, Date.now()).run();
  return json({ rows });
}
