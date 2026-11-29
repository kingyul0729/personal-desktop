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
export async function handleUnitPrices(request, env, owner) {
  const db = env.INV_DB;
  if (!db) return json({ error: '저장소가 연결되지 않았습니다.' }, 503);
  await ensure(db);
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
