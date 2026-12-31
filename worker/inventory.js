// 피부팀 재고 — 품목·거래처·구매조건·주문·입고·출고·업체 보관 잔량·일일 재고·월말/연말 보고.
// 데이터는 팀 공용 D1(INV_DB). 사용자가 정한 규칙(2026-11-08):
// - 일반 구매: 실제 병원에 들어온 수량만 병원재고 증가. 결제금액은 고른 구매조건 그대로. 증정은 결제금액 제외·재고 포함.
// - 선결제: 결제 때 업체 보관 잔량를 만들고, 입고확정 때 잔량 차감 + 병원재고 증가를 한 번에(batch) 처리. 추가 결제 없음.
//   구매와 반입은 다른 기록이다: 반입은 구매가 아니라 재고 위치 이동(업체 → 병원)이라 금액을 다시 계산하지 않는다.
//   개당원가 = 실제 구매금액 ÷ 증정 포함 총수량.
// - 일반 품목: 등록된 구매조건(가격표·증정조건)이 있으면 그대로, 없으면 구매단가 × 수량. 업체 보관 잔량·업체 보관 잔량은 건드리지 않음.
// 핵심: 일반 품목은 기존 구매단가 기준으로 입고 처리하고, 선결제 품목은 최초 구매 시에만 결제 처리한다.
//       이후 병원 반입은 업체 보관 잔량에서 병원재고로 이동만 하며 구매금액은 다시 계산하지 않는다.
// - 선결제 주문 때 '병원 입고 수량'을 정하면(2026-11-09 사용자 지정) 그 수량은 반입 예정(inv_orders prepaid=1, status 'ordered',
//   memo 'from:<선결제 주문 id>')으로만 남고 업체 보관 잔량에 그대로 있다. 실제 도착을 '입고확정'할 때 도착 수량만
//   업체 보관 잔량 − / 병원재고 + (기존 반입과 같은 prepaid_in). 예정보다 적게 와도 그 예정은 끝나고 나머지는 업체 보관 잔량에 남는다.
// - 출고: 병원재고만 재고단위로 차감. 금액·업체 보관 잔량는 건드리지 않음.
// - 단위는 숫자만 비교하지 않고 품목에 등록된 구성수량(pack_qty: 주문단위 1개 = 재고단위 몇 개)으로 환산.
// - 입고·출고 기록 삭제 = 그 기록이 바꾼 병원재고·업체 보관 잔량를 정확히 되돌림(기록마다 증감값을 저장해 둠).
// - 단가 미확인 품목은 price=null 그대로(0원으로 바꾸지 않음).
import { flowUse, yearUse } from './invFlow.js';
import { useCheck } from './invUseCheck.js';
import { isRedDay } from './redDays.js';
import { dailyPatientsAuto } from './staff.js';
import { ensureInvSchema, INV_TABLES } from './invSchema.js';
import { moveTxDate, keepCountStmts, ordered } from './invTxDate.js';
import { handleBalance, planUse, useStmt, undoUseStmt, usedInPeriod, balTable } from './invBalance.js';
import { oldFixLeft } from './invOldFix.js';
import { fixCheck } from './invCheck.js';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const bad = (error, status = 400) => json({ error }, status);
const num = v => (v === '' || v == null ? null : Number(v));
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const round = v => Math.round(v * 1000) / 1000;
const kstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const fmtNum = v => String(round(v));
const okDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

async function all(db, sql, ...args) { return (await db.prepare(sql).bind(...args).all()).results || []; }
async function one(db, sql, ...args) { return db.prepare(sql).bind(...args).first(); }

async function itemsWithOptions(db) {
  const items = await all(db, `SELECT i.*, v.name AS vendor_name FROM inv_items i LEFT JOIN inv_vendors v ON v.id = i.vendor_id WHERE i.active = 1 ORDER BY i.sort, i.id`);
  const opts = await all(db, `SELECT * FROM inv_options WHERE active = 1 ORDER BY item_id, sort, id`);
  for (const it of items) it.options = opts.filter(o => o.item_id === it.id);
  const lastBuys = await all(db, `SELECT t.item_id, t.amount, t.qty, t.bonus_qty FROM inv_tx t WHERE t.deleted_at IS NULL AND t.kind = 'prepaid_buy' AND t.id = (SELECT max(id) FROM inv_tx x WHERE x.item_id = t.item_id AND x.kind = 'prepaid_buy' AND x.deleted_at IS NULL)`);
  // 최근 주문(품목별 재고 화면 숫자 칸, 보기만): 취소한 주문 빼고 가장 늦은 주문일·수량
  const lastOrders = await all(db, `SELECT o.item_id, o.ordered_at, o.qty + o.bonus_qty AS qty FROM inv_orders o WHERE o.status <> 'cancelled' AND o.id = (SELECT x.id FROM inv_orders x WHERE x.item_id = o.item_id AND x.status <> 'cancelled' ORDER BY x.ordered_at DESC, x.id DESC LIMIT 1)`);
  for (const it of items) {
    const lo = lastOrders.find(x => x.item_id === it.id);
    it.last_order = lo ? { date: lo.ordered_at, qty: lo.qty } : null;
    const b = it.prepaid ? lastBuys.find(x => x.item_id === it.id) : null;
    it.unit_cost = b ? unitCostOf(b) : null; // 실질 취득단가(증정 포함)
    it.paid_unit_cost = b && b.amount != null && b.qty > 0 && b.bonus_qty > 0 ? Math.round((b.amount / b.qty) * 100) / 100 : null; // 유상 구매단가(증정이 있을 때만 다름)
  }
  return items;
}

// 기록 하나 = 재고 증감 하나. 같은 batch 안에서 품목 재고를 바꾸고 기록을 남긴다(둘 중 하나만 되는 일이 없게).
function txStatements(db, item, t) {
  const hd = round(t.hospital_delta || 0), vd = round(t.vendor_delta || 0);
  return [
    db.prepare(`UPDATE inv_items SET hospital_stock = round(hospital_stock + ?, 3), vendor_stock = round(vendor_stock + ?, 3), updated_at = ? WHERE id = ?`).bind(hd, vd, Date.now(), item.id),
    db.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, order_id, daily_date, invoice, memo, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      t.date, t.kind, item.id, round(t.qty || 0), round(t.bonus_qty || 0), t.amount ?? null, hd, vd,
      round((item.hospital_stock || 0) + hd), round((item.vendor_stock || 0) + vd), t.order_id ?? null, t.daily_date ?? null, t.invoice ? 1 : 0, t.memo || null, t.by || null, Date.now()),
  ];
}

// 일반 품목 구매금액 = 등록 구매단가(주문단위 1개 가격) × 주문단위 수(재고단위 수량 ÷ 구성수량). 단가 미확인이면 null.
function priceFor(item, stockQty) {
  if (item.price == null) return null;
  return Math.round(item.price * (stockQty / (item.pack_qty || 1)));
}
// 선결제 개당원가 = 실제 구매금액 ÷ 증정 포함 총수량(가장 최근 선결제 구매 기준)
const unitCostOf = tx => (tx && tx.amount != null && tx.qty + tx.bonus_qty > 0 ? Math.round((tx.amount / (tx.qty + tx.bonus_qty)) * 100) / 100 : null);

// 결제 시점(2026-11-12 사용자): 카드·온라인결제는 늘 '주문 시 결제', 그 밖(계좌입금·방문결제)은 업체마다 저장한 값, 안 정했으면 미정(null)
const PAY_METHODS = ['카드결제', '온라인결제', '계좌입금', '방문결제'];
const timingOf = v => (v && (v.pay_timing === 'order' || v.pay_timing === 'month') ? v.pay_timing : /카드|온라인|홈페이지/.test(v?.payment_method || '') ? 'order' : null);
// 옵션 기간(행사): 비우면 늘. 그 날짜가 기간 안이면 주문 가능
const optOpen = (o, date) => (!o.start_date || o.start_date <= date) && (!o.end_date || date <= o.end_date);
const OUT_OF_PERIOD = '행사 기간이 아닌 옵션이에요.';
async function vendorList(db) { return all(db, `SELECT v.*, round(coalesce((SELECT sum(CASE b.kind WHEN 'add' THEN b.amount ELSE -b.amount END) FROM inv_vendor_bal b WHERE b.vendor_id = v.id AND b.deleted_at IS NULL), 0)) AS balance FROM inv_vendors v ORDER BY v.active DESC, v.sort, v.id`); } // balance = 업체 잔액(원)
// 업체 입력값 정리(새 업체·업체 정보 수정 공통). 계좌는 공개 저장소라 코드에 넣지 않고 앱에서만 받는다.
function vendorFields(body) {
  const t = k => (body[k] == null || String(body[k]).trim() === '' ? null : String(body[k]).trim().slice(0, 100));
  const method = t('payment_method');
  // 팀장 결제(2026-11-20 사용자: 바이더퀄리티는 팀장이 결제 — 보고서엔 보이되 병원 지출 계산에서 뺌)는 결제 시점 칸에 'leader'로
  const pt = body.pay_timing === 'leader' ? 'leader' : /카드|온라인|홈페이지/.test(method || '') ? 'order' : ['order', 'month'].includes(body.pay_timing) ? body.pay_timing : null;
  return { name: t('name'), company: t('company'), payment_method: method, pay_timing: pt, bank: t('bank'), account: t('account'), holder: t('holder') };
}

async function loadItem(db, id) {
  const it = await one(db, 'SELECT * FROM inv_items WHERE id = ?', Number(id));
  return it || null;
}

function optionUnits(item, o) {
  // 구매조건의 수량·증정은 재고단위로 저장돼 있다(입력 화면에서 주문단위 × 구성수량으로 환산해 저장).
  return { qty: Number(o.qty) || 0, bonus: Number(o.bonus_qty) || 0, amount: o.amount == null ? null : Number(o.amount) };
}

// 그날 팀장이 출근했는지(사용자 지정 2026-11-08): 출근한 날은 품목 방식대로, 아니면(미입력·휴무·연차·상담·빨간 날) 화면이
// 당일 사용량을 닫고 마감재고만 받는다. 기록·수정은 언제든 가능. 못 센 날 생긴 재고 차이는 따로 표시하지 않는다.
// 마감일 기준 재고(2026-11-09 사용자: '입력한 시간이 아니라 사용자가 지정한 기준 날짜에 따라 계산'):
// 지금 병원재고에서 그 날짜 뒤(date > 마감일)에 생긴 입고·출고·반입·재고 맞추기 증감을 빼면 그날 마감 뒤 재고가 된다.
// 기록을 언제 입력했는지와 상관없이 기록의 날짜만 본다.
async function stockAtDates(db, date) {
  // +item_id: 품목 색인으로 표 전체를 읽지 않고 날짜 색인(그 날 뒤 기록만)을 쓰게
  const rows = await all(db, `SELECT item_id, sum(hospital_delta) AS d FROM inv_tx WHERE deleted_at IS NULL AND date > ? GROUP BY +item_id`, date);
  return new Map(rows.map(r => [r.item_id, r.d || 0]));
}

async function dailyCheck(db, date) {
  const lead = await db.prepare(`SELECT a.attendance, a.etc_type FROM staff s LEFT JOIN staff_attendance a ON a.staff_id = s.id AND a.work_date = ? WHERE s.is_leader = 1 ORDER BY s.status = 'retired', s.id LIMIT 1`).bind(date).first().catch(() => null);
  const att = lead?.attendance || null;
  const works = att === '정상근무' || (att === '기타' && lead?.etc_type === 'time');
  const label = works ? null : att ? (att === '상담' ? '풀상담일' : att === '공휴일' ? '휴일' : att === '기타' ? '무급' : `팀장 ${att}`) : isRedDay(date) ? '휴일' : '팀장 근태 미입력';
  // 작성제외: 빨간 날은 무조건(병원 휴무, 2026-11-11 사용자), 팀장 휴무·연차·미기록·풀상담·병원휴무·휴일. 근태 미입력은 작성 대상.
  const red = isRedDay(date);
  const skip = red || (!works && ['휴무', '연차', '미기록', '상담', '병원휴무', '휴일', '공휴일'].includes(att));
  return { ok: works && !red, label: red ? '휴일' : label, skip };
}

// 팀장이 근무하지 않은 날의 재고체크 총 피부관리 인원(2026-12-31 사용자: 평소엔 직원 성과·예약표 관리 수, '근무 안 한 날이 보통 상담·휴무·연차 —
// 그건 재고체크의 총 관리 인원으로'). 그런 날은 성과표가 직원 관리 수를 빼므로(팀장 기준) 두 숫자가 겹치지 않는다.
// 날 고르기는 성과표의 팀장 기준(staff.js leaderWorkContext)과 같게: 팀장 근태 상담·휴무·연차·미기록·미입력 — 병원 휴무일(빨간 날·병원휴무·공휴일)은 뺌
async function leaderOffPatients(db, from, to) {
  try {
    const lead = await one(db, `SELECT id FROM staff WHERE is_leader = 1 LIMIT 1`);
    const att = new Map(lead ? (await all(db, `SELECT work_date, attendance FROM staff_attendance WHERE staff_id = ? AND work_date BETWEEN ? AND ?`, lead.id, from, to)).map(r => [r.work_date, r.attendance]) : []);
    const closed = new Set((await all(db, `SELECT work_date FROM staff_day_status WHERE status = 'clinic_off' AND work_date BETWEEN ? AND ?`, from, to)).map(r => r.work_date));
    let patients = 0, days = 0;
    for (const r of await all(db, `SELECT date, patients FROM inv_daily WHERE date BETWEEN ? AND ? AND patients > 0`, from, to)) {
      const a = att.get(r.date);
      if (closed.has(r.date) || isRedDay(r.date) || a === '병원휴무' || a === '공휴일') continue;
      if (a && !['휴무', '연차', '상담', '미기록'].includes(a)) continue; // 팀장 근무일은 성과표
      patients += r.patients; days++;
    }
    return { patients, days };
  } catch { return null; }
}

// ── 거래명세서 사진(2026-11-09 사용자 지정) ──
// 입고·선결제·반입 기록에 사진(또는 PDF)을 건다. 한 장을 같은 날 여러 기록에 걸 수 있고, 한 기록에 여러 장도 된다.
// 파일은 가격표 이미지와 같은 저장소(BUCKET: R2 또는 D1 조각)에 'inventory-invoices/…'로, 로그인한 사람만 받는다.
const INVOICE_KINDS = ['in', 'prepaid_buy', 'prepaid_in'];
function fileType(bytes) {
  const b = new Uint8Array(bytes.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'image/heic';
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  return null;
}
// 명세서 한 장 = 같은 날·같은 업체 입고(2026-11-10 사용자 지정). 품목·수량은 기록마다 따로, 사진만 한 번. 업체나 날짜가 다르면 따로 올린다.
async function txGroupInfo(db, ids) {
  if (!ids.length) return [];
  return all(db, `SELECT t.id, t.kind, t.date, coalesce(i.vendor_id, 0) AS vendor_id FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.id IN (${ids.map(() => '?').join(',')})`, ...ids);
}
const oneGroup = rows => rows.every(r => r.date === rows[0].date && r.vendor_id === rows[0].vendor_id);
const SAME_GROUP_ERR = '같은 날·같은 업체 입고만 한 명세서로 묶을 수 있어요.';
async function groupMates(db, tx) { // 같은 날·같은 업체의 다른 입고 기록
  return all(db, `SELECT t.id FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.date = ? AND coalesce(i.vendor_id, 0) = ? AND t.kind IN ('in','prepaid_buy','prepaid_in') AND t.id <> ?`, tx.date, tx.vendor_id, tx.id);
}
async function uploadInvoice(request, env, db, user) {
  if (!env.BUCKET) return bad('파일 저장소가 연결되지 않았어요.', 503);
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  let ids = [...new Set(String(form?.get('tx_ids') || '').split(',').map(Number).filter(n => n > 0))];
  if (!(file && typeof file.arrayBuffer === 'function') || !file.size) return bad('사진을 골라 주세요.');
  if (file.size > 15 * 1024 * 1024) return bad('15MB 이하 파일만 올릴 수 있어요.');
  if (!ids.length) return bad('명세서를 걸 기록을 골라 주세요.');
  const txs = await txGroupInfo(db, ids);
  if (txs.length !== ids.length || txs.some(t => !INVOICE_KINDS.includes(t.kind))) return bad('입고·선결제 기록에만 명세서를 걸 수 있어요.');
  if (!oneGroup(txs)) return bad(SAME_GROUP_ERR);
  if (form?.get('group') === '1') { // 입고확정과 함께 올린 사진: 같은 날·같은 업체에서 아직 사진 없는 기록에도 함께
    const mates = await all(db, `SELECT t.id FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.date = ? AND coalesce(i.vendor_id, 0) = ? AND t.kind IN ('in','prepaid_buy','prepaid_in') AND NOT EXISTS (SELECT 1 FROM inv_invoice_links l WHERE l.tx_id = t.id)`, txs[0].date, txs[0].vendor_id);
    ids = [...new Set([...ids, ...mates.map(r => r.id)])];
  }
  const bytes = await file.arrayBuffer();
  const mime = fileType(bytes);
  if (!mime) return bad('사진(JPG·PNG·HEIC) 또는 PDF만 올릴 수 있어요.');
  const key = `inventory-invoices/${crypto.randomUUID()}`;
  await env.BUCKET.put(key, bytes, { httpMetadata: { contentType: mime } });
  try {
    await db.prepare('INSERT INTO inv_invoices (object_key, mime, size, created_by, created_at) VALUES (?, ?, ?, ?, ?)').bind(key, mime, bytes.byteLength, user, Date.now()).run();
    const inv = await one(db, 'SELECT id FROM inv_invoices WHERE object_key = ?', key);
    await db.batch([...ids.map(id => db.prepare('INSERT OR IGNORE INTO inv_invoice_links (invoice_id, tx_id) VALUES (?, ?)').bind(inv.id, id)),
      ...ids.map(id => db.prepare('UPDATE inv_tx SET invoice = 1 WHERE id = ?').bind(id))]); // 사진이 올라가야 '명세서 받음'
    return json({ ok: true, id: inv.id, linked: ids.length });
  } catch (e) { await env.BUCKET.delete(key).catch(() => {}); throw e; }
}
async function invoiceFile(env, db, id) {
  const row = await one(db, 'SELECT object_key, mime FROM inv_invoices WHERE id = ?', id);
  const obj = row && env.BUCKET && await env.BUCKET.get(row.object_key);
  if (!obj) return bad('파일을 찾을 수 없어요.', 404);
  return new Response(obj.body, { headers: { 'content-type': row.mime || 'application/octet-stream', 'cache-control': 'private, max-age=86400' } });
}
// 사진이 더 이상 어느 기록에도 걸려 있지 않으면 파일까지 지운다
async function dropOrphanInvoices(env, db) {
  // 지우거나 취소한 기록의 명세서도 증빙으로 남긴다(2026-11-11 사용자). 어느 기록에도 안 걸린 사진(사진 삭제)만 파일까지 지움.
  const orphans = await all(db, 'SELECT id, object_key FROM inv_invoices WHERE id NOT IN (SELECT invoice_id FROM inv_invoice_links)');
  for (const o of orphans) {
    await db.batch([db.prepare('DELETE FROM inv_invoice_links WHERE invoice_id = ?').bind(o.id), db.prepare('DELETE FROM inv_invoices WHERE id = ?').bind(o.id)]);
    if (env.BUCKET) await env.BUCKET.delete(o.object_key).catch(() => {});
  }
}

export async function handleInventory(request, env, url, user) {
  const db = env.INV_DB;
  if (!db) return json({ error: '재고 데이터베이스가 연결되지 않았어요.', unavailable: true }, 503);
  try { await ensureInvSchema(db); }
  catch { return json({ error: '재고 자료를 잠시 불러오지 못했어요. 새로고침해 주세요.' }, 503); }
  const path = url.pathname.slice('/api/inventory'.length) || '/';
  const m = request.method;
  // 같은 요청 두 번 받기 방지(2026-11-09 사용자 문서 8번): 화면이 저장 한 번마다 고유 번호(x-req-id)를 붙인다.
  // 같은 번호가 다시 오면(재시도·두 번 누름) 처음 결과만 돌려주고 재고·결제는 다시 바꾸지 않는다.
  const reqId = m === 'GET' ? null : request.headers.get('x-req-id');
  if (reqId && /^[\w-]{8,64}$/.test(reqId)) {
    try { await db.prepare('INSERT INTO inv_requests (id, path, created_at) VALUES (?,?,?)').bind(reqId, `${m} ${path}`, Date.now()).run(); }
    catch {
      const seen = await one(db, 'SELECT response FROM inv_requests WHERE id = ?', reqId).catch(() => null);
      if (!seen?.response) return bad('같은 요청을 처리하고 있어요. 잠시 뒤 다시 확인해 주세요.', 409);
      let prev = { ok: true }; try { prev = JSON.parse(seen.response); } catch { /* 저장이 잘렸어도 처음 요청은 끝났음 */ }
      return json({ ...prev, duplicate: true });
    }
    const res = await inventoryRoute(request, env, url, user, db, path, m);
    if (res.ok) {
      let text = await res.clone().text();
      if (text.length > 4000) { let d = {}; try { d = JSON.parse(text); } catch { /* */ } text = JSON.stringify({ ok: true, ...(d.tx_id != null ? { tx_id: d.tx_id } : {}) }); }
      await db.prepare('UPDATE inv_requests SET response = ? WHERE id = ?').bind(text, reqId).run().catch(() => undefined);
    }
    else await db.prepare('DELETE FROM inv_requests WHERE id = ?').bind(reqId).run().catch(() => undefined);
    return res;
  }
  return inventoryRoute(request, env, url, user, db, path, m);
}

async function inventoryRoute(request, env, url, user, db, path, m) {
  if (m === 'POST' && path === '/invoices') return uploadInvoice(request, env, db, user);
  if (m === 'GET' && /^\/invoices\/\d+\/file$/.test(path)) return invoiceFile(env, db, Number(path.split('/')[2]));
  const body = m === 'GET' ? {} : await request.json().catch(() => ({}));
  try {
    // ── 예전 자료 넣기: 사진에서 옮긴 직원·재고 숫자 파일(old-app-data.json)을 처음 한 번만 넣는다 ──
    // 화면이 표마다 조각으로 나눠 보낸다(요청 하나의 D1 호출 수를 작게). 넣은 뒤에는 막힘(쓰던 자료를 덮지 않게).
    // 예전 자료를 넣은 뒤 더 받은 근태·성과 숫자: 없는 날만 추가하고, 비어 있는 관리 인원·지정 환자 수만 채운다(이미 입력한 값은 안 덮음).
    // 연차는 사용 수 계산이 얽혀 있어 추가하지 않는다.
    if (m === 'POST' && path === '/import-merge') {
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (rows.length > 15) return bad('자료 형식이 맞지 않아요.');
      const cols = (await all(db, 'PRAGMA table_info(staff_attendance)')).map(r => r.name).filter(c => c !== 'id');
      let added = 0, filled = 0, skipped = 0;
      for (const r of rows) {
        if (!r || !r.staff_id || !/^\d{4}-\d{2}-\d{2}$/.test(r.work_date || '')) { skipped++; continue; }
        const cur = await one(db, 'SELECT id, attendance, etc_type, managed_count, designated_count FROM staff_attendance WHERE staff_id = ? AND work_date = ?', r.staff_id, r.work_date);
        if (cur) {
          const mg = (cur.attendance === '정상근무' || (cur.attendance === '기타' && cur.etc_type === 'time')) && cur.managed_count == null && r.managed_count != null ? r.managed_count : null;
          const dg = cur.designated_count == null && r.designated_count != null ? r.designated_count : null;
          if (mg != null || dg != null) { await db.prepare('UPDATE staff_attendance SET managed_count = coalesce(managed_count, ?), designated_count = coalesce(designated_count, ?) WHERE id = ?').bind(mg, dg, cur.id).run(); filled++; }
          continue;
        }
        if (r.attendance === '연차') { skipped++; continue; }
        const keys = Object.keys(r).filter(k => cols.includes(k));
        await db.prepare(`INSERT OR IGNORE INTO staff_attendance (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...keys.map(k => r[k] ?? null)).run();
        added++;
      }
      return json({ ok: true, added, filled, skipped });
    }

    if (path === '/import') {
      const done = await one(db, `SELECT value FROM inv_meta WHERE key = 'import'`);
      if (m === 'GET') return json({ imported: done?.value || null });
      if (done) return bad('예전 자료는 이미 넣었어요.', 409);
      if (body.step === 'start') {
        await db.batch([...INV_TABLES, 'inv_daily_log'].map(t => db.prepare(`DELETE FROM ${t}`)));
        await db.prepare(`INSERT OR REPLACE INTO inv_meta (key, value) VALUES ('import_started', ?)`).bind(new Date().toISOString()).run();
        return json({ ok: true });
      }
      if (body.step === 'rows') {
        const started = await one(db, `SELECT value FROM inv_meta WHERE key = 'import_started'`);
        if (!started) return bad('처음부터 다시 넣어 주세요.');
        if (!INV_TABLES.includes(body.table) || !Array.isArray(body.rows) || body.rows.length > 40) return bad('자료 형식이 맞지 않아요.');
        const cols = (await all(db, `PRAGMA table_info(${body.table})`)).map(r => r.name);
        const stmts = body.rows.map(row => {
          const keys = Object.keys(row || {}).filter(k => cols.includes(k));
          return db.prepare(`INSERT OR REPLACE INTO ${body.table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...keys.map(k => (row[k] === undefined ? null : row[k])));
        });
        if (stmts.length) await db.batch(stmts);
        return json({ ok: true, count: stmts.length });
      }
      if (body.step === 'finish') {
        await db.prepare(`UPDATE inv_options SET amount = 450000 WHERE item_id = 1010 AND qty = 300 AND prepaid = 1 AND amount = 360000`).run(); // 예전 파일의 잘못된 36만원 고침
        await db.prepare(`INSERT OR REPLACE INTO inv_meta (key, value) VALUES ('import', ?)`).bind(`${new Date().toISOString()} ${String(body.label || '').slice(0, 60)}`).run();
        return json({ ok: true });
      }
      return bad('알 수 없는 단계예요.');
    }

    if (m === 'GET' && path === '/state') {
      const imported = await one(db, `SELECT value FROM inv_meta WHERE key = 'import'`);
      const [vendors, items, orders] = await Promise.all([
        vendorList(db),
        itemsWithOptions(db),
        all(db, `SELECT o.*, i.name AS item_name, i.stock_unit, (SELECT coalesce(sum(t.qty + t.bonus_qty + t.vendor_delta), 0) FROM inv_tx t WHERE t.order_id = o.id AND t.deleted_at IS NULL AND t.cancelled_at IS NULL AND t.kind = 'in') AS received_qty,
          (SELECT p.qty + p.bonus_qty FROM inv_orders p WHERE o.memo = 'from:' || p.id) AS contract_qty, (SELECT p.amount FROM inv_orders p WHERE o.memo = 'from:' || p.id) AS contract_amount FROM inv_orders o JOIN inv_items i ON i.id = o.item_id WHERE o.status = 'ordered' ORDER BY o.ordered_at, o.id`),
      ]);
      return json({ today: kstToday(), imported: imported?.value || null, vendors, items, orders });
    }

    // ── 업체 잔액(invBalance.js) ──
    if (path === '/vendor-bal' || path.startsWith('/vendor-bal/')) { const r = await handleBalance(db, path, m, body, user); if (r) return r; }

    // ── 품목 ──
    if (m === 'POST' && path === '/items') {
      const name = String(body.name || '').trim();
      if (!name) return bad('품목 이름을 입력해 주세요.');
      const f = {
        name, vendor_id: num(body.vendor_id), category: body.category || null, stock_unit: String(body.stock_unit || 'ea').trim(),
        order_unit: body.order_unit ? String(body.order_unit).trim() : null, pack_qty: num(body.pack_qty), price: num(body.price),
        min_stock: num(body.min_stock) ?? 0, daily_mode: ['usage', 'usage_only', 'count'].includes(body.daily_mode) ? body.daily_mode : null, // usage = 당일 사용량+마감재고 · usage_only = 당일 사용량만 · count = 마감재고만(2026-11-25 체크 두 개)
        prepaid: body.prepaid ? 1 : 0, is_pack: body.is_pack ? 1 : 0, memo: body.memo || null,
      };
      if (f.pack_qty != null && !(f.pack_qty > 0)) return bad('구성수량은 0보다 커야 해요.');
      // 새 업체를 품목과 같이 저장(2026-11-12 사용자: 업체 탭 없이 거래처에서 '+ 새 업체')
      if (body.new_vendor) {
        const v = vendorFields(body.new_vendor);
        if (!v.name) return bad('업체명을 입력해 주세요.');
        if (!v.payment_method || !v.payment_method.split('·').every(x => PAY_METHODS.includes(x.trim()))) return bad('결제 방법을 골라 주세요.');
        if (!v.pay_timing) return bad('결제 시점을 골라 주세요.');
        if (await one(db, 'SELECT id FROM inv_vendors WHERE name = ?', v.name)) return bad('같은 이름의 업체가 이미 있어요. 거래처에서 골라 주세요.');
        const sort = (await one(db, 'SELECT coalesce(max(sort), 0) + 1 AS s FROM inv_vendors'))?.s || 0;
        await db.prepare('INSERT INTO inv_vendors (name, company, payment_method, pay_timing, bank, account, holder, sort) VALUES (?,?,?,?,?,?,?,?)')
          .bind(v.name, v.company, v.payment_method, v.pay_timing, ...(v.payment_method.includes('계좌입금') ? [v.bank, v.account, v.holder] : [null, null, null]), sort).run();
        f.vendor_id = (await one(db, 'SELECT id FROM inv_vendors WHERE name = ?', v.name)).id;
      }
      if (body.id) {
        await db.prepare(`UPDATE inv_items SET name=?, vendor_id=?, category=?, stock_unit=?, order_unit=?, pack_qty=?, price=?, min_stock=?, daily_mode=?, prepaid=?, is_pack=?, memo=?, updated_at=? WHERE id=?`)
          .bind(f.name, f.vendor_id, f.category, f.stock_unit, f.order_unit, f.pack_qty, f.price, f.min_stock, f.daily_mode, f.prepaid, f.is_pack, f.memo, Date.now(), Number(body.id)).run();
      } else {
        await db.prepare(`INSERT INTO inv_items (name, vendor_id, category, stock_unit, order_unit, pack_qty, price, min_stock, daily_mode, prepaid, is_pack, memo, sort, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(f.name, f.vendor_id, f.category, f.stock_unit, f.order_unit, f.pack_qty, f.price, f.min_stock, f.daily_mode, f.prepaid, f.is_pack, f.memo, 9999, Date.now(), Date.now()).run();
      }
      // 가격은 있는데 구매조건이 없으면 '주문단위 1개 = 등록 단가' 조건을 하나 만들어 바로 주문할 수 있게 한다
      const saved = body.id ? await loadItem(db, body.id) : await one(db, 'SELECT * FROM inv_items ORDER BY id DESC LIMIT 1');
      if (saved && saved.price != null && !saved.prepaid && !(await one(db, 'SELECT id FROM inv_options WHERE item_id = ? AND active = 1', saved.id))) {
        const pack = saved.pack_qty || 1;
        await db.prepare('INSERT INTO inv_options (item_id, label, qty, bonus_qty, amount, prepaid, sort, created_at) VALUES (?,?,?,?,?,0,0,?)')
          .bind(saved.id, `1${saved.order_unit || saved.stock_unit}${pack !== 1 ? `(${pack}${saved.stock_unit})` : ''}`, pack, 0, saved.price, Date.now()).run();
      }
      return json({ ok: true, items: await itemsWithOptions(db), vendors: await vendorList(db), vendor_id: f.vendor_id, item_id: saved?.id ?? null });
    }
    if (m === 'DELETE' && path.startsWith('/items/')) {
      await db.prepare('UPDATE inv_items SET active = 0, updated_at = ? WHERE id = ?').bind(Date.now(), Number(path.split('/')[2])).run();
      return json({ ok: true });
    }

    // ── 구매조건(품목마다 여러 개: 구매수량 / 총 결제금액 / 증정수량) ──
    if (m === 'POST' && path === '/vendors') {
      // 거래처 결제 정보(결제 방법·회사명·은행·계좌번호·예금주)는 앱에서 입력(2026-11-11 — 공개 저장소에 계좌를 적지 않기 위해)
      const v = await one(db, 'SELECT * FROM inv_vendors WHERE id = ?', Number(body.id) || 0);
      if (!v) return bad('거래처를 찾을 수 없어요.', 404);
      // 거래 중단·재개(2026-11-12): 새 주문 목록에서만 빠지고 재고·일일재고·기록은 그대로
      if (body.active != null && Object.keys(body).every(k => k === 'id' || k === 'active')) {
        await db.prepare('UPDATE inv_vendors SET active = ? WHERE id = ?').bind(body.active ? 1 : 0, v.id).run();
        return json({ ok: true, vendors: await vendorList(db) });
      }
      const f = vendorFields(body);
      const name = f.name || v.name;
      if (name !== v.name && await one(db, 'SELECT id FROM inv_vendors WHERE name = ? AND id <> ?', name, v.id)) return bad('같은 이름의 업체가 이미 있어요.');
      // 결제 시점을 안 보냈으면 저장된 값 유지(카드·온라인면 늘 주문 시)
      const pt = 'pay_timing' in body || /카드|온라인|홈페이지/.test(f.payment_method || '') ? f.pay_timing : v.pay_timing;
      await db.prepare('UPDATE inv_vendors SET name = ?, company = ?, payment_method = ?, pay_timing = ?, bank = ?, account = ?, holder = ? WHERE id = ?')
        .bind(name, f.company, f.payment_method, pt, f.bank, f.account, f.holder, v.id).run();
      return json({ ok: true, vendors: await vendorList(db) });
    }
    if (m === 'POST' && path === '/options') {
      const item = await loadItem(db, body.item_id);
      if (!item) return bad('품목을 찾을 수 없어요.', 404);
      const qty = num(body.qty), bonus = num(body.bonus_qty) ?? 0, amount = num(body.amount);
      if (!(qty > 0)) return bad('구매수량을 입력해 주세요.');
      if (bonus < 0) return bad('증정수량은 0 이상이어야 해요.');
      if (amount != null && amount < 0) return bad('결제금액은 0 이상이어야 해요.');
      const label = String(body.label || '').trim() || null;
      const prepaid = body.prepaid != null ? (body.prepaid ? 1 : 0) : (item.prepaid ? 1 : 0);
      // 행사 기간(2026-11-12 사용자: 업체 문자로 오는 월·연 행사 — 비우면 늘)
      const sd = body.start_date ? String(body.start_date) : null, ed = body.end_date ? String(body.end_date) : null;
      if ((sd && !okDate(sd)) || (ed && !okDate(ed))) return bad('기간 날짜를 확인해 주세요.');
      if (sd && ed && sd > ed) return bad('기간의 끝 날짜가 시작보다 빨라요.');
      if (body.id) await db.prepare('UPDATE inv_options SET label=?, qty=?, bonus_qty=?, amount=?, prepaid=?, unit_label=?, start_date=?, end_date=? WHERE id=? AND item_id=?').bind(label, qty, bonus, amount, prepaid, body.unit_label || null, sd, ed, Number(body.id), item.id).run();
      else await db.prepare('INSERT INTO inv_options (item_id, label, qty, bonus_qty, amount, prepaid, unit_label, sort, created_at, start_date, end_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(item.id, label, qty, bonus, amount, prepaid, body.unit_label || null, 99, Date.now(), sd, ed).run();
      return json({ ok: true, items: await itemsWithOptions(db) });
    }
    if (m === 'DELETE' && path.startsWith('/options/')) {
      await db.prepare('UPDATE inv_options SET active = 0 WHERE id = ?').bind(Number(path.split('/')[2])).run();
      return json({ ok: true, items: await itemsWithOptions(db) });
    }

    // ── 주문(발주): 등록된 구매조건 하나를 골라 그 결제금액·수량·증정을 그대로 적용 ──
    // ── 선결제 품목 주문(2026-11-09 사용자 지정 규칙) ──
    // (사용자 문서의 '업체 보관 잔량' = 화면의 '업체 보관 잔량') 주문수량을 먼저 업체 보관 잔량(업체 보관 잔량 − 받기 전 반입 예정)에서 모두 쓰고, 모자랄 때만 신규 선결제 옵션 하나를 골라 한 번에 결제한다
    // (부분 선결제·부분 결제 없음). 업체 보관 잔량만으로 되면 신규 선결제를 만들지 않는다.
    // 주문 때는 업체 보관 잔량을 빼지 않는다(주문 후 업체 보관 잔량은 예상값). 실제 차감은 '입고확정' 때만: 업체 보관 잔량 − 실제 도착, 병원재고 + 실제 도착을 한 batch로.
    if (m === 'POST' && path === '/prepaid-order') {
      const item = await loadItem(db, body.item_id);
      if (!item) return bad('품목을 찾을 수 없어요.', 404);
      if (!item.prepaid) return bad('선결제 품목이 아니에요.');
      const qty = num(body.qty);
      if (!(qty > 0)) return bad('병원 입고 수량을 입력해 주세요.');
      const date = okDate(body.date) ? body.date : kstToday();
      const pend = await one(db, `SELECT coalesce(sum(qty), 0) AS q FROM inv_orders WHERE item_id = ? AND prepaid = 1 AND status = 'ordered'`, item.id);
      const keep = round((item.vendor_stock || 0) - (pend?.q || 0));
      const short = round(Math.max(0, qty - Math.max(0, keep)));
      let opt = null;
      if (short > 0) {
        opt = await one(db, 'SELECT * FROM inv_options WHERE id = ? AND item_id = ? AND active = 1 AND prepaid = 1', Number(body.option_id), item.id);
        if (!opt) return bad(`업체 보관 잔량이 ${short} ${item.stock_unit} 모자라요. 신규 선결제 옵션을 골라 주세요.`);
        if (!optOpen(opt, date)) return bad(OUT_OF_PERIOD);
        if (opt.qty + (opt.bonus_qty || 0) < short) return bad('고른 선결제 옵션으로도 모자라요. 더 큰 옵션을 골라 주세요.');
      } else if (body.option_id) return bad('업체 보관 잔량으로 충분해서 신규 선결제가 필요 없어요.');
      // 결제 기록·주문 연결·반입 예정을 한 batch로(중간에 끊기거나 다른 요청이 끼어도 엉키지 않게)
      const stmts = [];
      if (opt) {
        const total = round(opt.qty + (opt.bonus_qty || 0));
        stmts.push(db.prepare(`INSERT INTO inv_orders (item_id, option_id, option_label, ordered_at, qty, bonus_qty, amount, prepaid, status, memo, created_by, created_at) VALUES (?,?,?,?,?,?,?,1,'paid',?,?,?)`)
            .bind(item.id, opt.id, opt.label, date, opt.qty, opt.bonus_qty || 0, opt.amount, body.memo || null, user, Date.now()),
          ...txStatements(db, item, { date, kind: 'prepaid_buy', qty: opt.qty, bonus_qty: opt.bonus_qty || 0, amount: opt.amount, vendor_delta: total, memo: body.memo || opt.label, by: user }),
          db.prepare(`UPDATE inv_tx SET order_id = (SELECT max(id) FROM inv_orders) WHERE id = (SELECT max(id) FROM inv_tx)`));
        const use = body.use_balance ? await planUse(db, item.vendor_id, opt.amount) : 0;
        if (use > 0) stmts.push(useStmt(db, item.vendor_id, use, date, user));
      }
      stmts.push(db.prepare(`INSERT INTO inv_orders (item_id, option_id, option_label, ordered_at, qty, bonus_qty, amount, prepaid, status, memo, created_by, created_at)
        VALUES (?,?,?,?,?,0,0,1,'ordered', CASE WHEN ? THEN 'from:' || (SELECT max(id) FROM inv_orders) ELSE 'keep' END, ?, ?)`)
        .bind(item.id, opt?.id ?? null, '입고 예정', date, round(qty), opt ? 1 : 0, user, Date.now()));
      await db.batch(stmts);
      const newQty = opt ? round(opt.qty + (opt.bonus_qty || 0)) : 0;
      return json({ ok: true, keep, qty, after: round(keep + newQty - qty), option: opt?.label ?? null, new_amount: opt?.amount ?? 0, pay: opt?.amount ?? 0 });
    }
    if (m === 'POST' && path === '/orders') {
      const item = await loadItem(db, body.item_id);
      if (!item) return bad('품목을 찾을 수 없어요.', 404);
      const opt = await one(db, 'SELECT * FROM inv_options WHERE id = ? AND item_id = ? AND active = 1', Number(body.option_id), item.id);
      if (!opt) return bad('구매조건을 골라 주세요.');
      const count = num(body.count) ?? 1;
      if (!(count > 0) || !Number.isInteger(count)) return bad('주문 개수는 1 이상의 정수예요.');
      const date = okDate(body.date) ? body.date : kstToday();
      if (!optOpen(opt, date)) return bad(OUT_OF_PERIOD);
      const u = optionUnits(item, opt);
      const qty = u.qty * count, bonus = u.bonus * count, amount = u.amount == null ? null : u.amount * count;
      if (opt.prepaid) {
        // 선결제: 결제와 동시에 업체 보관 잔량 생성. 병원재고는 반입(입고확정) 때 늘어난다.
        const ship = num(body.ship_qty) ?? 0;
        if (!isNum(ship) || ship < 0 || ship > qty + bonus) return bad(`병원 입고 수량은 0 ~ ${round(qty + bonus)} ${item.stock_unit} 사이로 적어 주세요.`);
        const stmts = [db.prepare(`INSERT INTO inv_orders (item_id, option_id, option_label, ordered_at, qty, bonus_qty, amount, prepaid, status, memo, created_by, created_at) VALUES (?,?,?,?,?,?,?,1,'paid',?,?,?)`)
          .bind(item.id, opt.id, opt.label, date, qty, bonus, amount, body.memo || null, user, Date.now()),
        ...txStatements(db, item, { date, kind: 'prepaid_buy', qty, bonus_qty: bonus, amount, vendor_delta: qty + bonus, memo: body.memo || opt.label, by: user, invoice: 0 })];
        stmts.push(db.prepare(`UPDATE inv_tx SET order_id = (SELECT max(id) FROM inv_orders) WHERE id = (SELECT max(id) FROM inv_tx)`));
        const use = body.use_balance ? await planUse(db, item.vendor_id, amount) : 0;
        if (use > 0) stmts.push(useStmt(db, item.vendor_id, use, date, user));
        if (ship > 0) stmts.push(db.prepare(`INSERT INTO inv_orders (item_id, option_id, option_label, ordered_at, qty, bonus_qty, amount, prepaid, status, memo, created_by, created_at) VALUES (?,?,?,?,?,0,0,1,'ordered','from:' || (SELECT max(id) FROM inv_orders),?,?)`)
          .bind(item.id, opt.id, '입고 예정', date, round(ship), user, Date.now()));
        await db.batch(stmts); // 한 batch(한 트랜잭션)라 max(id)가 이 요청 것
        return json({ ok: true, prepaid: true, ship });
      }
      // 업체 잔액에서 차감(2026-11-19): 주문 금액과 남은 잔액 중 작은 만큼. 모자라면 나머지만 실제 결제.
      const use = body.use_balance ? await planUse(db, item.vendor_id, amount) : 0;
      await db.batch([db.prepare(`INSERT INTO inv_orders (item_id, option_id, option_label, ordered_at, qty, bonus_qty, amount, prepaid, status, memo, created_by, created_at) VALUES (?,?,?,?,?,?,?,0,'ordered',?,?,?)`)
        .bind(item.id, opt.id, opt.label, date, qty, bonus, amount, body.memo || null, user, Date.now()), ...(use > 0 ? [useStmt(db, item.vendor_id, use, date, user)] : [])]);
      return json({ ok: true, used: use });
    }
    if (m === 'POST' && /^\/orders\/\d+\/cancel$/.test(path)) {
      // 일부라도 받은 주문은 '취소' 대신 받은 만큼으로 마감(나머지가 안 오는 경우)
      const oid = Number(path.split('/')[2]);
      const got = await one(db, `SELECT count(*) AS n FROM inv_tx WHERE deleted_at IS NULL AND cancelled_at IS NULL AND order_id = ? AND kind IN ('in','prepaid_in')`, oid);
      const r = await db.prepare(`UPDATE inv_orders SET status = ?, received_at = CASE WHEN ? = 'closed' THEN ? ELSE received_at END WHERE id = ? AND status = 'ordered'`)
        .bind(got?.n ? 'closed' : 'cancelled', got?.n ? 'closed' : 'cancelled', kstToday(), oid).run(); // 손으로 마감한 주문은 'closed' — 도착 기록을 지워도 다시 열리지 않음
      if (!r.meta?.changes) return bad('취소할 주문을 찾을 수 없어요.', 404);
      if (!got?.n) await undoUseStmt(db, oid, user).run(); // 취소한 주문에 걸린 잔액 차감은 되돌림(마감은 그대로)
      return json({ ok: true });
    }

    // ── 입고확정 ──
    // 일반 구매: 주문 1건을 받음(실제 도착 수량만 병원재고 +, 결제금액은 주문 그대로).
    // 선결제 반입: 업체 보관 잔량 - 실제 수량, 병원재고 + 실제 수량을 한 batch로. 결제금액 0.
    if (m === 'POST' && path === '/receive') {
      const actual = num(body.actual_qty);
      // 일반 품목 업체 보관(2026-11-12 사용자 '킵'): 돈은 냈는데 일부를 업체에 맡김 → 실제 도착은 병원재고, 업체 보관은 업체 보관 잔량
      const keepQ = num(body.keep_qty) ?? 0;
      if (!isNum(keepQ) || keepQ < 0) return bad('업체 보관 수량을 확인해 주세요.');
      const keepOk = keepQ > 0 && body.order_id;
      if (!(actual > 0) && !(keepOk && actual === 0)) return bad('실제 도착 수량을 입력해 주세요.');
      const date = okDate(body.date) ? body.date : kstToday();
      if (body.from_prepaid) {
        // 업체 보관에서 가져오기: 선결제 품목은 주문→받기로만(아래 막음), 일반 품목은 맡겨 둔 것을 여기서(2026-11-12)
        const item = await loadItem(db, body.item_id);
        if (!item) return bad('품목을 찾을 수 없어요.', 404);
        if (actual > round(item.vendor_stock || 0)) return bad(`업체 보관 잔량(${round(item.vendor_stock || 0)} ${item.stock_unit})보다 많이 받을 수 없어요.`);
        // 같은 물건을 두 번 받지 않게: 받기 전 반입 예정이 있으면 그 줄에서 입고확정
        if (await one(db, `SELECT id FROM inv_orders WHERE item_id = ? AND prepaid = 1 AND status = 'ordered'`, item.id)) return bad('받기 전 입고 예정이 있어요. 위 주문한 것 받기에서 입고확정해 주세요.', 409);
        await db.batch(ordered(actual, txStatements(db, item, { date, kind: 'prepaid_in', qty: actual, amount: 0, hospital_delta: actual, vendor_delta: -actual, memo: body.memo, by: user, invoice: 0 }), await keepCountStmts(db, item.id, date, actual, user)));
        return json({ ok: true, item: await loadItem(db, item.id), tx_id: (await one(db, `SELECT max(id) AS id FROM inv_tx WHERE item_id = ? AND kind = 'prepaid_in'`, item.id)).id });
      }
      if (body.order_id) {
        const order = await one(db, `SELECT * FROM inv_orders WHERE id = ? AND status = 'ordered'`, Number(body.order_id));
        if (!order) return bad('받을 주문을 찾을 수 없어요.', 404);
        const item = await loadItem(db, order.item_id);
        // 같은 주문을 두 기기에서 동시에 받으면 하나만 되게: 주문별 받기 번호를 먼저 잡는다(겹치면 batch 전체가 취소됨)
        const seen = await one(db, 'SELECT count(*) AS n FROM inv_tx WHERE order_id = ?', order.id);
        const lock = db.prepare('INSERT INTO inv_requests (id, path, created_at) VALUES (?,?,?)').bind(`recv:${order.id}:${seen?.n || 0}`, 'receive-lock', Date.now());
        if (order.prepaid && keepQ > 0) return bad('선결제 품목은 업체 보관 칸이 없어요.');
        if (order.prepaid) {
          // 선결제 반입 예정: 실제 도착 수량만 업체 보관 잔량 → 병원재고로 옮긴다(금액 없음). 주문 수량보다 많이는 못 받음(오타 방지).
          const oq = round(order.qty + (order.bonus_qty || 0));
          if (actual > oq) return bad(`주문 수량(${oq} ${item.stock_unit})보다 많이 받을 수 없어요. 더 받으려면 주문을 하나 더 해 주세요.`);
          if (actual > round(item.vendor_stock || 0)) return bad(`업체 보관 잔량(${round(item.vendor_stock || 0)} ${item.stock_unit})보다 많이 받을 수 없어요.`);
          await db.batch([lock,
            db.prepare(`UPDATE inv_orders SET status = 'received', received_at = ? WHERE id = ? AND status = 'ordered'`).bind(date, order.id),
            ...ordered(actual, txStatements(db, item, { date, kind: 'prepaid_in', qty: actual, amount: 0, hospital_delta: actual, vendor_delta: -actual, order_id: order.id, memo: body.memo, by: user, invoice: 0 }), await keepCountStmts(db, item.id, date, actual, user)),
          ]);
          return json({ ok: true, tx_id: (await one(db, 'SELECT max(id) AS id FROM inv_tx WHERE order_id = ?', order.id)).id });
        }
        // 나눠서 도착(2026-11-09 사용자 지정): 도착할 때마다 그날 날짜로 따로 기록. 결제금액은 처음 받은 기록에 한 번만,
        // 다음 도착분은 0원. 주문 수량을 다 받을 때까지 주문은 '받기 전'에 남는다(남은 것이 안 오면 주문 줄에서 '마감').
        const got = await one(db, `SELECT coalesce(sum(CASE WHEN cancelled_at IS NULL THEN qty + bonus_qty + vendor_delta ELSE 0 END), 0) AS q, count(*) AS n FROM inv_tx WHERE deleted_at IS NULL AND order_id = ? AND kind = 'in'`, order.id);
        const total = round(order.qty + (order.bonus_qty || 0)), left = round(total - (got?.q || 0));
        const first = !(got?.n > 0);
        const got2 = round(actual + keepQ);
        if (got2 > left) return bad(`남은 수량(${left} ${item.stock_unit})보다 많이 받을 수 없어요. 더 온 것은 '증정·행사로 받기'로 적어 주세요.`);
        // 프로모션·서비스(2026-12-31 사용자: 마스크 행사가 + 10+3처럼 주문할 땐 정해지지 않은 덤을 받을 때 명세서 사진과 함께 수량·단위를 직접, 가격은 그대로):
        // 주문과 따로 한 줄(같은 날·같은 업체라 입출고 내역·명세서는 한 묶음) — 결제 0원, 주문 수량·남은 수량·결제에는 안 들어감
        const promo = num(body.promo_qty) ?? 0;
        if (!isNum(promo) || promo < 0) return bad('프로모션·서비스 수량을 확인해 주세요.');
        const done = got2 >= left;
        const nth = (got?.n || 0) + 1;
        const base = body.memo || (first && done ? order.option_label : `${order.option_label || '주문'} · 나눠 받음 ${nth}차`);
        const memo = keepQ > 0 ? `${body.memo ? `${body.memo} · ` : ''}주문 ${fmtNum(total)} · 도착 ${fmtNum(actual)} · 업체 보관 ${fmtNum(keepQ)}` : base;
        const promoTx = promo > 0 ? txStatements(db, { ...item, hospital_stock: round((item.hospital_stock || 0) + actual), vendor_stock: round((item.vendor_stock || 0) + keepQ) },
          { date, kind: 'in', qty: 0, bonus_qty: promo, amount: 0, hospital_delta: promo, memo: `프로모션·서비스 · ${order.option_label || '주문'}`, by: user, invoice: 0 }) : [];
        const inQty = round(actual + promo);
        await db.batch([lock,
          ...(done ? [db.prepare(`UPDATE inv_orders SET status = 'received', received_at = ? WHERE id = ? AND status = 'ordered'`).bind(date, order.id)] : []),
          ...ordered(inQty, [...txStatements(db, item, { date, kind: 'in', qty: actual, bonus_qty: 0, amount: first ? order.amount : 0, hospital_delta: actual, vendor_delta: keepQ, order_id: order.id,
            memo, by: user, invoice: 0 }), ...promoTx], inQty ? await keepCountStmts(db, item.id, date, inQty, user) : []),
        ]);
        return json({ ok: true, left: done ? 0 : round(left - got2), tx_id: (await one(db, 'SELECT max(id) AS id FROM inv_tx WHERE order_id = ?', order.id)).id });
      }
      // 주문 없이 바로 받은 일반 입고: 금액을 안 넣으면 등록된 구매단가 × 수량(주문단위는 구성수량으로 환산). 단가 미확인이면 금액 없음.
      if (keepQ > 0) return bad('업체 보관은 주문한 것을 받을 때만 적을 수 있어요.');
      const item = await loadItem(db, body.item_id);
      if (!item) return bad('품목을 찾을 수 없어요.', 404);
      if (item.prepaid) return bad('선결제 품목은 재고주문에서 주문한 뒤 받기에서 입고확정해 주세요.');
      const bonus = num(body.bonus_qty) ?? 0;
      if (bonus < 0 || bonus > actual) return bad('증정 수량을 확인해 주세요.');
      let amount = num(body.amount);
      if (amount != null && amount < 0) return bad('금액은 0 이상이어야 해요.');
      if (amount == null) amount = priceFor(item, actual - bonus);
      await db.batch(ordered(actual, txStatements(db, item, { date, kind: 'in', qty: actual - bonus, bonus_qty: bonus, amount, hospital_delta: actual, memo: body.memo, by: user, invoice: 0 }), await keepCountStmts(db, item.id, date, actual, user)));
      return json({ ok: true, amount, tx_id: (await one(db, `SELECT max(id) AS id FROM inv_tx WHERE item_id = ? AND kind = 'in'`, item.id)).id });
    }

    // ── 출고: 병원재고만 재고단위로 차감 ──
    if (m === 'POST' && path === '/out') {
      const item = await loadItem(db, body.item_id);
      if (!item) return bad('품목을 찾을 수 없어요.', 404);
      const qty = num(body.qty);
      if (!(qty > 0)) return bad('출고 수량을 입력해 주세요.');
      if (qty > round(item.hospital_stock || 0)) return bad(`병원재고(${round(item.hospital_stock || 0)} ${item.stock_unit})보다 많이 출고할 수 없어요.`);
      const date = okDate(body.date) ? body.date : kstToday();
      await db.batch(ordered(-qty, txStatements(db, item, { date, kind: 'out', qty, hospital_delta: -qty, memo: body.memo, by: user }), await keepCountStmts(db, item.id, date, -qty, user)));
      return json({ ok: true });
    }

    // ── 재고 맞추기(실사): 센 수량으로 병원재고·업체 보관 잔량을 맞추고 차이를 기록(삭제하면 되돌림) ──
    if (m === 'POST' && path === '/adjust') {
      const item = await loadItem(db, body.item_id);
      if (!item) return bad('품목을 찾을 수 없어요.', 404);
      const h = num(body.hospital_stock), v = num(body.vendor_stock);
      if ((h != null && h < 0) || (v != null && v < 0)) return bad('수량은 0 이상이어야 해요.');
      const hd = h == null ? 0 : round(h - item.hospital_stock), vd = v == null ? 0 : round(v - item.vendor_stock);
      if (!hd && !vd) return json({ ok: true, unchanged: true });
      const adate = okDate(body.date) ? body.date : kstToday();
      await db.batch(ordered(hd, txStatements(db, item, { date: adate, kind: 'adjust', qty: Math.abs(hd || vd), hospital_delta: hd, vendor_delta: vd, memo: body.memo || '재고 맞추기', by: user }), await keepCountStmts(db, item.id, adate, hd, user)));
      return json({ ok: true });
    }

    // ── 기록 삭제: 그 기록의 증감을 그대로 되돌림 ──
    if (m === 'DELETE' && path.startsWith('/tx/')) {
      const tx = await one(db, 'SELECT * FROM inv_tx WHERE id = ? AND deleted_at IS NULL', Number(path.split('/')[2]));
      if (!tx) return bad('기록을 찾을 수 없어요.', 404);
      // 지우면 재고가 0보다 적어지는 기록은 지우지 않는다(예: 이미 병원으로 반입한 선결제 구매 기록)
      const cur = await loadItem(db, tx.item_id);
      if (cur) {
        const h = round(cur.hospital_stock - tx.hospital_delta), v = round(cur.vendor_stock - tx.vendor_delta);
        if (v < 0 && tx.vendor_delta > 0) return bad(tx.kind === 'prepaid_buy' ? '이 결제로 산 수량이 이미 병원에 입고돼서 지울 수 없어요. 입고 기록을 먼저 지워 주세요.' : '지우면 업체 보관 잔량이 0보다 적어져요.', 409);
        if (h < 0 && tx.hospital_delta > 0) return bad('지우면 병원재고가 0보다 적어져요. 그 뒤 출고 기록을 먼저 확인해 주세요.', 409);
      }
      const stmts = [
        db.prepare(`UPDATE inv_items SET hospital_stock = round(hospital_stock - ?, 3), vendor_stock = round(vendor_stock - ?, 3), updated_at = ? WHERE id = ?`).bind(tx.hospital_delta, tx.vendor_delta, Date.now(), tx.item_id),
        db.prepare('UPDATE inv_tx SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL').bind(Date.now(), user, tx.id),
      ];
      if (tx.order_id && tx.kind === 'in' && tx.amount) {
        // 나눠 받은 주문: 결제금액이 걸린 첫 기록은 뒤 도착분을 먼저 지워야 지울 수 있다(금액이 사라지지 않게)
        const later = await one(db, `SELECT count(*) AS n FROM inv_tx WHERE deleted_at IS NULL AND order_id = ? AND kind = 'in' AND id <> ?`, tx.order_id, tx.id);
        if (later?.n) return bad('같은 주문의 나중 도착 기록부터 지워 주세요.', 409);
      }
      if (tx.order_id && (tx.kind === 'in' || tx.kind === 'prepaid_in')) stmts.push(db.prepare(`UPDATE inv_orders SET status = 'ordered', received_at = NULL WHERE id = ? AND status = 'received'`).bind(tx.order_id)); // 손으로 마감('closed')한 주문은 그대로
      if (tx.order_id && tx.kind === 'prepaid_buy') {
        stmts.push(db.prepare(`UPDATE inv_orders SET status = 'cancelled' WHERE id = ?`).bind(tx.order_id));
        stmts.push(db.prepare(`UPDATE inv_orders SET status = 'cancelled' WHERE memo = ? AND status = 'ordered'`).bind(`from:${tx.order_id}`)); // 받기 전 반입 예정도 함께 취소
        stmts.push(undoUseStmt(db, tx.order_id, user)); // 이 결제에 쓴 업체 잔액도 되돌림
      }
      // 지운 기록 뒤에 이미 센 마감재고가 있으면 그 수량이 그대로 남게(일일재고 기록 자체를 지울 때는 빼고)
      const keep = tx.daily_date ? [] : await keepCountStmts(db, tx.item_id, tx.date, -tx.hospital_delta, user);
      await db.batch(ordered(-tx.hospital_delta, stmts, keep));
      return json({ ok: true, item: await loadItem(db, tx.item_id) });
    }
    if (m === 'POST' && /^\/tx\/\d+\/cancel$/.test(path)) {
      // 입고 취소(2026-11-11 사용자 문서): 그 입고로 늘었던 재고만 되돌리고 기록·명세서·결제금액은 그대로 '취소' 상태로 보관.
      // 선결제 입고는 업체 보관 잔량도 같은 수량 복구. 이미 취소한 기록은 다시 반영하지 않음. 뒤에 센 일일재고 수량은 그대로(keepCountStmts).
      const tx = await one(db, 'SELECT * FROM inv_tx WHERE id = ? AND deleted_at IS NULL', Number(path.split('/')[2]));
      if (!tx) return bad('기록을 찾을 수 없어요.', 404);
      if (!['in', 'prepaid_in'].includes(tx.kind) || tx.daily_date) return bad('입고 기록만 취소할 수 있어요.');
      if (tx.cancelled_at) return json({ ok: true, unchanged: true });
      const reason = String(body.reason || '').trim().slice(0, 200);
      if (!reason) return bad('취소 사유를 적어 주세요.');
      const item = await loadItem(db, tx.item_id);
      const hd = -tx.hospital_delta, vd = -tx.vendor_delta;
      if (round(item.hospital_stock + hd) < 0) return bad(`병원재고(${round(item.hospital_stock)} ${item.stock_unit})가 모자라요. 그 뒤 출고 기록을 먼저 확인해 주세요.`, 409);
      if (round(item.vendor_stock + vd) < 0) return bad('업체 보관에 맡긴 수량을 이미 가져왔어요. 가져온 기록을 먼저 확인해 주세요.', 409);
      const now = Date.now();
      const stmts = [
        db.prepare(`UPDATE inv_items SET hospital_stock = round(hospital_stock + ?, 3), vendor_stock = round(vendor_stock + ?, 3), updated_at = ? WHERE id = ?`).bind(hd, vd, now, item.id),
        db.prepare(`UPDATE inv_tx SET hospital_delta = 0, vendor_delta = 0, memo = trim(coalesce(memo, '') || ' ' || ?), cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ?, updated_by = ? WHERE id = ? AND cancelled_at IS NULL`)
          .bind(`(입고 취소 ${fmtNum(Math.abs(tx.hospital_delta))}→0)`, now, user, reason, now, user, tx.id),
      ];
      if (tx.order_id) stmts.push(db.prepare(`UPDATE inv_orders SET status = 'ordered', received_at = NULL WHERE id = ? AND status = 'received'`).bind(tx.order_id));
      // 입고한 날·그 뒤에 이미 센 마감재고가 있으면 그 수량은 그대로 두고, 취소로 생긴 차이는 그 날 '재고 차이'로만(사용량으로 세지 않음)
      const keep = await keepCountStmts(db, item.id, tx.date, hd, user, false, true);
      await db.batch(ordered(hd, stmts, keep));
      return json({ ok: true, item: await loadItem(db, item.id), kept: keep.kept || null, diff: keep.kept ? -hd : 0 });
    }
    if (m === 'DELETE' && /^\/invoices\/\d+$/.test(path)) {
      // 명세서 사진 지우기(걸린 기록 모두에서 빠짐)
      const id = Number(path.split('/')[2]);
      const linked = await all(db, 'SELECT tx_id FROM inv_invoice_links WHERE invoice_id = ?', id);
      await db.prepare('DELETE FROM inv_invoice_links WHERE invoice_id = ?').bind(id).run();
      // 사진이 하나도 안 남은 기록은 '명세서 받음'도 풀림
      if (linked.length) await db.batch(linked.map(l => db.prepare('UPDATE inv_tx SET invoice = 0 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM inv_invoice_links WHERE tx_id = ?)').bind(l.tx_id, l.tx_id)));
      await dropOrphanInvoices(env, db);
      return json({ ok: true });
    }
    if (m === 'POST' && path === '/invoices/join') {
      // 사진 없이 입고확정한 기록: 같은 날·같은 업체에 이미 올린 명세서가 딱 한 장이면 거기에 함께 건다
      const [tx] = await txGroupInfo(db, [Number(body.tx_id) || 0]);
      if (!tx || !INVOICE_KINDS.includes(tx.kind)) return json({ ok: true, linked: false });
      const mates = await groupMates(db, tx);
      const invs = mates.length ? await all(db, `SELECT DISTINCT invoice_id FROM inv_invoice_links WHERE tx_id IN (${mates.map(() => '?').join(',')})`, ...mates.map(r => r.id)) : [];
      if (invs.length !== 1) return json({ ok: true, linked: false });
      await db.batch([db.prepare('INSERT OR IGNORE INTO inv_invoice_links (invoice_id, tx_id) VALUES (?, ?)').bind(invs[0].invoice_id, tx.id), db.prepare('UPDATE inv_tx SET invoice = 1 WHERE id = ?').bind(tx.id)]);
      return json({ ok: true, linked: true });
    }
    if (m === 'POST' && /^\/invoices\/\d+\/links$/.test(path)) {
      // 이미 올린 사진을 같은 날 다른 기록에도 걸기
      const id = Number(path.split('/')[2]);
      const ids = (Array.isArray(body.tx_ids) ? body.tx_ids : []).map(Number).filter(n => n > 0);
      if (!ids.length) return bad('기록을 골라 주세요.');
      const already = (await all(db, 'SELECT tx_id FROM inv_invoice_links WHERE invoice_id = ?', id)).map(r => r.tx_id);
      const info = await txGroupInfo(db, [...new Set([...already, ...ids])]);
      if (!oneGroup(info)) return bad(SAME_GROUP_ERR);
      await db.batch([...ids.map(t => db.prepare(`INSERT OR IGNORE INTO inv_invoice_links (invoice_id, tx_id) SELECT ?, id FROM inv_tx WHERE id = ? AND deleted_at IS NULL AND kind IN ('in','prepaid_buy','prepaid_in')`).bind(id, t)),
        ...ids.map(t => db.prepare('UPDATE inv_tx SET invoice = 1 WHERE id = ? AND EXISTS (SELECT 1 FROM inv_invoice_links WHERE tx_id = ?)').bind(t, t))]);
      return json({ ok: true });
    }
    // 지난 기록 넣기(2026-11-29 사용자 '1~5월 거래명세서 지난 기록용으로, 연말 계산은 되고 수량은 증가하면 안 돼'):
    // 명세서를 옮겨 적은 파일 {format:'dachaeum-past-receipts', rows:[{date, vendor, item, qty, bonus_qty?, amount, memo?}]} — 받은 주문 + 입고 기록(병원재고·업체 보관 증감 0)
    // 지출은 다른 입고와 같은 길로 월말·연말에 잡히고, 재고 숫자는 그대로. 업체·품목 이름이 하나라도 없으면 아무것도 안 넣음. 같은 날·품목·수량·금액 지난 기록은 건너뜀.
    // 월말 결제 업체는 지난 달이라 그 달을 결제 완료로 표시(이미 표시가 있으면 그대로).
    if (m === 'POST' && path === '/past-records') {
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (body.format !== 'dachaeum-past-receipts' || !rows.length) return bad('지난 기록 파일이 아니에요.');
      if (rows.length > 200) return bad('한 번에 200줄까지 넣을 수 있어요.');
      const today = kstToday();
      const vendors = await all(db, 'SELECT id, name, pay_timing, payment_method FROM inv_vendors');
      const items = await all(db, 'SELECT id, name, vendor_id, stock_unit, hospital_stock, vendor_stock, prepaid FROM inv_items');
      const missing = [], plan = [], newItems = [];
      for (const [k, r] of rows.entries()) {
        const date = String(r?.date || ''), qty = num(r?.qty), bonus = num(r?.bonus_qty) || 0, amount = num(r?.amount);
        if (!okDate(date) || date >= today) { missing.push(`${k + 1}번째 줄 날짜`); continue; }
        if (!(qty > 0) || !(amount >= 0)) { missing.push(`${k + 1}번째 줄 수량·금액`); continue; }
        const v = r.vendor ? vendors.find(x => x.name === String(r.vendor).trim()) : null;
        if (r.vendor && !v) { missing.push(`업체 '${r.vendor}'`); continue; }
        const name = String(r.item || '').trim();
        const cands = items.filter(x => x.name === name && (!v || x.vendor_id === v.id));
        // 지금은 안 쓰는 예전 제품(2026-12-24 사용자 2025년 명세서): 줄에 new_item이 있고 업체가 있으면 숨긴 품목(active 0)으로 만들어 기록만 건다 — 품목 목록·일일재고에는 안 보임
        if (!cands.length && r.new_item && v && name) {
          let ni = newItems.find(x => x.name === name && x.vendor_id === v.id);
          if (!ni) { ni = { id: null, name, vendor_id: v.id, stock_unit: String(r.unit || 'ea').slice(0, 10), hospital_stock: 0, vendor_stock: 0, prepaid: 0, fresh: true }; newItems.push(ni); }
          plan.push({ date, qty, bonus, amount, item: ni, memo: r.memo ? String(r.memo).slice(0, 200) : '' }); continue;
        }
        if (cands.length !== 1) { missing.push(`품목 '${r.item}'${v ? ` (${v.name})` : ''}`); continue; }
        plan.push({ date, qty, bonus, amount, item: cands[0], memo: r.memo ? String(r.memo).slice(0, 200) : '' });
      }
      if (missing.length) return bad(`앱에 없는 이름이 있어 넣지 않았어요: ${[...new Set(missing)].join(', ')}`);
      for (const ni of newItems) {
        const res = await db.prepare(`INSERT INTO inv_items (name, vendor_id, category, stock_unit, order_unit, pack_qty, price, min_stock, memo, sort, active, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, 1, NULL, 0, '지난 기록용 품목', 900, 0, ?, ?)`)
          .bind(ni.name, ni.vendor_id, ni.stock_unit, ni.stock_unit, Date.now(), Date.now()).run();
        ni.id = res.meta?.last_row_id;
        if (!ni.id) ni.id = (await one(db, 'SELECT id FROM inv_items WHERE name = ? AND vendor_id = ? ORDER BY id DESC LIMIT 1', ni.name, ni.vendor_id)).id;
      }
      const now = Date.now(), stmts = [], marks = new Set();
      let added = 0, skipped = 0;
      for (const p of plan) {
        const dup = await one(db, `SELECT 1 FROM inv_tx WHERE deleted_at IS NULL AND kind IN ('in', 'prepaid_buy') AND item_id = ? AND date = ? AND qty = ? AND coalesce(amount, 0) = ? AND hospital_delta = 0 AND vendor_delta = 0 AND memo LIKE '지난 기록%'`, p.item.id, p.date, round(p.qty), p.amount);
        if (dup) { skipped++; continue; }
        const memo = ['지난 기록 · 병원재고 추가 안 함', p.memo].filter(Boolean).join(' · ');
        // 선결제 품목의 돈 나간 줄 = 지난 선결제 결제(업체 보관 잔량도 안 바꿈) → 보고서의 선결제 신규 구매로 잡힘
        if (p.item.prepaid && p.amount > 0) {
          stmts.push(db.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, order_id, daily_date, invoice, memo, created_by, created_at)
            VALUES (?, 'prepaid_buy', ?, ?, ?, ?, 0, 0, ?, ?, NULL, NULL, 0, ?, ?, ?)`).bind(p.date, p.item.id, round(p.qty), round(p.bonus), p.amount, p.item.hospital_stock || 0, p.item.vendor_stock || 0, memo, user, now));
          const v = vendors.find(x => x.id === p.item.vendor_id);
          if (v && v.pay_timing === 'month') marks.add(`paid:${v.id}:${p.date.slice(0, 7)}`);
          added++; continue;
        }
        stmts.push(
          db.prepare(`INSERT INTO inv_orders (item_id, option_id, option_label, ordered_at, qty, bonus_qty, amount, prepaid, status, received_at, memo, created_by, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, 0, 'received', ?, ?, ?, ?)`)
            .bind(p.item.id, `${fmtNum(p.qty + p.bonus)}${p.item.stock_unit || ''}`, p.date, round(p.qty), round(p.bonus), p.amount, p.date, memo, user, now),
          db.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, order_id, daily_date, invoice, memo, created_by, created_at)
            VALUES (?, 'in', ?, ?, ?, ?, 0, 0, ?, ?, (SELECT max(id) FROM inv_orders), NULL, 0, ?, ?, ?)`).bind(p.date, p.item.id, round(p.qty), round(p.bonus), p.amount, p.item.hospital_stock || 0, p.item.vendor_stock || 0, memo, user, now));
        const v = vendors.find(x => x.id === p.item.vendor_id);
        if (v && v.pay_timing === 'month' && p.amount > 0) marks.add(`paid:${v.id}:${p.date.slice(0, 7)}`);
        added++;
      }
      for (const key of marks) stmts.push(db.prepare(`INSERT OR IGNORE INTO inv_meta (key, value) VALUES (?, ?)`).bind(key, JSON.stringify({ date: today, by: user, past: true })));
      for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
      return json({ ok: true, added, skipped, total: plan.reduce((a, p) => a + p.amount, 0), new_items: newItems.length });
    }
    if (m === 'PATCH' && path.startsWith('/tx/')) {
      // 메모, 그리고 입고·출고·선결제 반입의 수량(2026-11-09 사용자 문서 7·8번): 고친 전후 차이만 재고에 반영, 결제금액은 그대로.
      const id = Number(path.split('/')[2]);
      // 날짜 고치기(2026-11-10 사용자: 6일에 들어온 300장을 9일로 입고확정해 6일 실사와 두 번 더해짐).
      // 병원재고 합계는 그대로. 옮긴 사이에 일일재고로 센 날이 있으면 그 날 센 마감재고가 그대로 남도록 그 날 '마감 전 재고 고침'만 반대로 맞춘다.
      if (body.date != null) {
        const tx = await one(db, 'SELECT * FROM inv_tx WHERE id = ? AND deleted_at IS NULL', id);
        if (!tx) return bad('기록을 찾을 수 없어요.', 404);
        if (!['in', 'out', 'prepaid_in', 'prepaid_buy'].includes(tx.kind) || tx.daily_date) return bad('이 기록은 날짜를 고칠 수 없어요.');
        const date = String(body.date);
        if (!okDate(date) || date > kstToday()) return bad('날짜를 확인해 주세요.');
        const err = await moveTxDate(db, tx, date, user);
        if (err) return bad(err);
        if (date !== tx.date) await db.prepare('UPDATE inv_tx SET updated_at = ?, updated_by = ? WHERE id = ?').bind(Date.now(), user, id).run();
        // 날짜가 바뀌면 다른 날 기록과 같이 건 명세서에서는 빠짐(명세서 = 같은 날·같은 업체). 혼자 걸린 사진은 그대로.
        const shared = date === tx.date ? [] : await all(db, 'SELECT invoice_id FROM inv_invoice_links l WHERE tx_id = ? AND EXISTS (SELECT 1 FROM inv_invoice_links l2 WHERE l2.invoice_id = l.invoice_id AND l2.tx_id <> l.tx_id)', id);
        if (shared.length) await db.batch([...shared.map(r => db.prepare('DELETE FROM inv_invoice_links WHERE invoice_id = ? AND tx_id = ?').bind(r.invoice_id, id)),
          db.prepare('UPDATE inv_tx SET invoice = CASE WHEN EXISTS (SELECT 1 FROM inv_invoice_links WHERE tx_id = ?) THEN 1 ELSE 0 END WHERE id = ?').bind(id, id)]);
        if (body.actual_qty == null) return json({ ok: true });
      }
      if (body.actual_qty != null) {
        const tx = await one(db, 'SELECT * FROM inv_tx WHERE id = ? AND deleted_at IS NULL', id);
        if (!tx) return bad('기록을 찾을 수 없어요.', 404);
        if (tx.cancelled_at) return bad('취소한 입고는 수량을 고칠 수 없어요.');
        if (tx.kind === 'in' && !tx.hospital_delta && !tx.vendor_delta && (tx.qty > 0 || tx.bonus_qty > 0)) return bad('지난 기록은 수량을 고칠 수 없어요. 지우고 다시 넣어 주세요.'); // 병원재고를 안 늘린 기록(2026-11-29)
        if (!['in', 'out', 'prepaid_in'].includes(tx.kind) || tx.daily_date) return bad(tx.daily_date ? '일일 마감 소모는 일일재고에서 고쳐 주세요.' : '이 기록은 수량을 고칠 수 없어요.');
        const actual = num(body.actual_qty);
        if (!(actual > 0)) return bad('수량은 0보다 커야 해요.');
        // 증정만 받은 줄(프로모션·서비스 등, 결제 0원 · 유상 수량 0 — 2026-12-31): 고치면 증정 수량이 바뀌고 유상 수량은 0 그대로
        const bonusOnly = tx.kind === 'in' && !(tx.qty > 0) && tx.bonus_qty > 0;
        if (tx.kind === 'in' && !bonusOnly && actual < tx.bonus_qty) return bad(`증정 수량(${tx.bonus_qty})보다 적게 고칠 수 없어요.`);
        if (tx.kind === 'in' && tx.vendor_delta > 0) return bad('업체 보관이 있는 입고는 수량을 고칠 수 없어요. 입고 취소 뒤 다시 받아 주세요.');
        const old = Math.abs(tx.hospital_delta);
        const diff = round(actual - old);
        if (!diff) return json({ ok: true, unchanged: true });
        const item = await loadItem(db, tx.item_id);
        const hd = tx.kind === 'out' ? -diff : diff, vd = tx.kind === 'prepaid_in' ? -diff : 0;
        if (round(item.hospital_stock + hd) < 0) return bad(`병원재고(${round(item.hospital_stock)} ${item.stock_unit})가 모자라요.`);
        if (round(item.vendor_stock + vd) < 0) return bad(`업체 보관 잔량(${round(item.vendor_stock)} ${item.stock_unit})보다 많이 받을 수 없어요.`);
        if (tx.order_id && tx.kind !== 'out') { // 주문으로 받은 기록은 주문 수량을 넘게 고치지 못함
          const o = await one(db, 'SELECT qty, bonus_qty FROM inv_orders WHERE id = ?', tx.order_id);
          const others = await one(db, `SELECT coalesce(sum(abs(hospital_delta) + CASE WHEN kind = 'in' THEN vendor_delta ELSE 0 END), 0) AS q FROM inv_tx WHERE deleted_at IS NULL AND order_id = ? AND id <> ? AND kind = ?`, tx.order_id, tx.id, tx.kind);
          const cap = o ? round(o.qty + (o.bonus_qty || 0) - (tx.kind === 'in' ? others?.q || 0 : 0)) : Infinity;
          if (actual > cap) return bad(`주문 수량을 넘게 고칠 수 없어요(최대 ${cap} ${item.stock_unit}).`);
        }
        const qty = tx.kind === 'in' ? (bonusOnly ? 0 : round(actual - tx.bonus_qty)) : actual;
        await db.batch(ordered(hd, [
          db.prepare(`UPDATE inv_items SET hospital_stock = round(hospital_stock + ?, 3), vendor_stock = round(vendor_stock + ?, 3), updated_at = ? WHERE id = ?`).bind(hd, vd, Date.now(), item.id),
          db.prepare(`UPDATE inv_tx SET qty = ?, bonus_qty = ?, hospital_delta = round(hospital_delta + ?, 3), vendor_delta = round(vendor_delta + ?, 3), hospital_after = round(coalesce(hospital_after, 0) + ?, 3), vendor_after = round(coalesce(vendor_after, 0) + ?, 3),
            memo = trim(coalesce(memo, '') || ' ' || ?), updated_at = ?, updated_by = ? WHERE id = ? AND deleted_at IS NULL`).bind(qty, bonusOnly ? actual : tx.bonus_qty, hd, vd, hd, vd, `(수량 ${fmtNum(old)}→${fmtNum(actual)} 수정 · ${user || ''})`.replace(' · )', ')'), Date.now(), user, id),
        ], await keepCountStmts(db, item.id, tx.date, hd, user)));
        return json({ ok: true, diff });
      }
      if (body.memo != null) await db.prepare('UPDATE inv_tx SET memo = ?, updated_at = ?, updated_by = ? WHERE id = ? AND deleted_at IS NULL')
        .bind(body.memo, Date.now(), user, id).run(); // 명세서 받음은 사진을 올려야만(2026-11-09 사용자)
      return json({ ok: true });
    }
    if (m === 'GET' && path === '/tx') {
      const from = url.searchParams.get('from') || '0000-01-01', to = url.searchParams.get('to') || '9999-12-31';
      const kind = url.searchParams.get('kind'), itemId = url.searchParams.get('item_id');
      // 병원재고 칸 = 그 날짜(같은 날은 기록 순서)까지의 재고. 저장할 때의 재고(hospital_after)는 늦게 적은 기록이면 그때 재고라 날짜와 안 맞아서(2026-11-10 사용자 '10/31 시트팩 맞아?') 지금 재고에서 그 뒤 기록을 빼서 다시 계산.
      const rows = await all(db, `SELECT t.*, round(i.hospital_stock - coalesce((SELECT sum(t2.hospital_delta) FROM inv_tx t2 WHERE t2.item_id = t.item_id AND t2.deleted_at IS NULL AND (t2.date > t.date OR (t2.date = t.date AND t2.id > t.id))), 0), 3) AS stock_asof,
        round(i.vendor_stock - coalesce((SELECT sum(t2.vendor_delta) FROM inv_tx t2 WHERE t2.item_id = t.item_id AND t2.deleted_at IS NULL AND (t2.date > t.date OR (t2.date = t.date AND t2.id > t.id))), 0), 3) AS vendor_asof, i.prepaid AS item_prepaid,
        i.name AS item_name, i.stock_unit, i.order_unit, i.pack_qty, i.vendor_id, v.name AS vendor_name, (SELECT group_concat(l.invoice_id) FROM inv_invoice_links l WHERE l.tx_id = t.id) AS invoice_ids FROM inv_tx t JOIN inv_items i ON i.id = t.item_id LEFT JOIN inv_vendors v ON v.id = i.vendor_id
        WHERE t.deleted_at IS NULL AND NOT (t.daily_date IS NOT NULL AND t.hospital_delta = 0) AND t.date BETWEEN ? AND ? ${kind ? `AND t.kind IN (${kind.split(',').map(() => '?').join(',')})` : ''} ${itemId ? 'AND t.item_id = ?' : ''}
        ORDER BY t.date DESC, t.id DESC LIMIT 500`, from, to, ...(kind ? kind.split(',') : []), ...(itemId ? [Number(itemId)] : []));
      // 업체 보관에서 가져온 줄: 처음 결제한 날짜(먼저 결제한 것부터 씀, 2026-11-12 사용자)
      const src = await keepSources(db, [...new Set(rows.filter(r => r.kind === 'prepaid_in' && r.vendor_delta < 0).map(r => r.item_id))]);
      for (const r of rows) if (src.has(r.id)) r.sources = src.get(r.id);
      return json({ rows });
    }

    // ── 일일 재고(마감) ──
    if (m === 'GET' && path === '/fix-check') return json(await fixCheck(db)); // 재고 기록 점검(읽기만, invCheck.js)
    if (m === 'GET' && path === '/fix-left') return oldFixLeft(inventoryRoute, env, url, db); // 예전 일일재고 사진 숫자 넣기(invOldFix.js)
    if (m === 'GET' && path === '/daily') {
      const date = okDate(url.searchParams.get('date')) ? url.searchParams.get('date') : kstToday();
      const day = await one(db, 'SELECT * FROM inv_daily WHERE date = ?', date);
      const items = await all(db, `SELECT i.id, i.name, i.stock_unit, i.hospital_stock, i.daily_mode, i.vendor_id, v.name AS vendor_name FROM inv_items i LEFT JOIN inv_vendors v ON v.id = i.vendor_id WHERE i.active = 1 AND i.daily_mode IS NOT NULL ORDER BY i.sort, i.id`);
      // 그날 일일재고가 바꾼 병원재고(소모 −, 실사가 더 많아 늘린 것 +)를 합친 순 사용량
      const used = await all(db, `SELECT item_id, round(sum(-hospital_delta), 3) AS qty FROM inv_tx WHERE deleted_at IS NULL AND daily_date = ? AND kind IN ('out', 'adjust') GROUP BY item_id`, date);
      const fixes = await all(db, `SELECT item_id, round(sum(hospital_delta), 3) AS q FROM inv_tx WHERE deleted_at IS NULL AND daily_date = ? AND kind = 'adjust' AND memo LIKE '마감 전 재고 고침%' GROUP BY item_id`, date);
      const since = new Date(Date.parse(date) - 14 * 864e5).toISOString().slice(0, 10);
      const recent = await all(db, `SELECT item_id, sum(qty) AS q FROM inv_tx WHERE deleted_at IS NULL AND kind = 'out' AND daily_date BETWEEN ? AND ? GROUP BY item_id`, since, date);
      const later = await stockAtDates(db, date);
      // 기록상태: 작성완료 / 작성제외 / 미작성(작성 대상인데 기록 없음). 작성일시·작성자는 저장 기록(inv_daily_log)에서.
      const check = await dailyCheck(db, date);
      const log = await all(db, 'SELECT id, data, created_by, created_at FROM inv_daily_log WHERE date = ? ORDER BY id', date);
      const written = !!day || used.length > 0;
      const record = { state: written ? 'done' : check.skip ? 'skip' : date <= kstToday() ? 'missing' : null,
        first_at: log[0]?.created_at ?? day?.updated_at ?? null, first_by: log[0]?.created_by ?? day?.updated_by ?? null,
        last_at: log.length ? log[log.length - 1].created_at : day?.updated_at ?? null, last_by: log.length ? log[log.length - 1].created_by : day?.updated_by ?? null,
        log: log.map(l => ({ at: l.created_at, by: l.created_by, ...JSON.parse(l.data || '{}') })) };
      return json({ date, record, check, patients_auto: await dailyPatientsAuto(db, date), day: day ? { ...day, extra: day.extra ? JSON.parse(day.extra) : {} } : null, items: items.map(it => ({ ...it, stock_at: round(it.hospital_stock - (later.get(it.id) || 0)), used: used.find(u => u.item_id === it.id)?.qty ?? null, open_fix: fixes.find(f => f.item_id === it.id)?.q ?? null, used15: recent.find(r => r.item_id === it.id)?.q ?? 0 })) });
    }
    if (m === 'POST' && path === '/daily') {
      const date = okDate(body.date) ? body.date : null;
      if (!date) return bad('날짜를 확인해 주세요.');
      const auto = date ? await dailyPatientsAuto(db, date) : null;
      const patients = auto ?? num(body.patients); // 성과에 관리 인원이 있으면 그 합계가 우선
      if (patients != null && (patients < 0 || !Number.isInteger(patients))) return bad('피부관리 인원은 0 이상의 정수예요.');
      const stmts = [db.prepare(`INSERT INTO inv_daily (date, patients, status, extra, updated_by, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(date) DO UPDATE SET patients = excluded.patients, status = excluded.status, extra = excluded.extra, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
        .bind(date, patients, body.status || null, JSON.stringify(body.extra || {}), user, Date.now())];
      // 마감재고로 적은 품목(2026-11-09 사용자): 실제로 센 수량이 그 날짜의 병원재고가 된다.
      // 마감 전 재고(마감일 기준 장부) − 마감재고 = 그날 바뀐 양. 못 적은 날(휴무·연차·상담 등)의 사용량을 나누거나 따로 빼지 않고,
      // 그 사이 입고·출고 기록은 그대로 둔 채 차이만 한 번 반영. 같은 날을 다시 저장하면 앞서 반영한 것을 되돌리고 새 값으로(중복 차감 없음).
      // 업체 보관 잔량는 바꾸지 않는다.
      const used = { ...(body.used || {}) };
      const closing = Object.entries(body.closing || {}).filter(([, v]) => v !== '' && v != null);
      // 마감 전 재고 고침(2026-11-09 사용자 '월말 보고서 사용량까지 정확하게'): 그 날 시작 재고를 직접 적으면
      // '마감 전 재고 고침'(조정) + 사용량 = 고친 마감 전 재고 − 마감재고(출고)로 나눠 기록. 병원재고 결과는 같고(센 마감재고), 월말 사용량만 정확해진다.
      const openOf = {}, ledgerOf = {}, cancelFix = {};
      if (closing.length) {
        const later = await stockAtDates(db, date);
        for (const [id, raw] of closing) {
          const left = num(raw);
          if (!isNum(left) || left < 0) return bad('마감재고는 0 이상이어야 해요.');
          const it = await loadItem(db, id);
          if (!it) continue;
          const prev = await one(db, `SELECT coalesce(sum(-hospital_delta), 0) AS q FROM inv_tx WHERE deleted_at IS NULL AND daily_date = ? AND item_id = ? AND kind IN ('out', 'adjust')`, date, it.id);
          const before = round(it.hospital_stock - (later.get(it.id) || 0) + (prev?.q || 0));
          used[id] = round(before - left); // 음수면 센 수량이 장부보다 많음 → 그만큼 늘림
          const rawOpen = body.opening?.[id];
          if ((rawOpen === undefined || rawOpen === '' || rawOpen === null) && it.daily_mode === 'count') {
            // 마감재고 품목을 다시 저장해도 앞서 남긴 재고 차이(입고 취소 등)는 사용량으로 바뀌지 않게 그대로
            const fx = await one(db, `SELECT coalesce(sum(hospital_delta), 0) AS f, count(*) AS n FROM inv_tx WHERE deleted_at IS NULL AND daily_date = ? AND item_id = ? AND kind = 'adjust' AND memo LIKE '%입고 취소%'`, date, it.id);
            if (fx?.n && fx.f && left <= round(before + fx.f)) { openOf[it.id] = round(before + fx.f); ledgerOf[it.id] = before; cancelFix[it.id] = true; }
            continue;
          }
          if (rawOpen !== undefined && rawOpen !== '' && rawOpen !== null) {
            const op = num(rawOpen);
            if (!isNum(op) || op < 0) return bad('마감 전 재고는 0 이상이어야 해요.');
            if (left > op) return bad(`${it.name}: 마감재고가 마감 전 재고(${op} ${it.stock_unit})보다 많아요.`);
            openOf[it.id] = op; ledgerOf[it.id] = before;
          }
        }
      }
      // 품목별 당일 사용량: 이전 마감 출고를 되돌리고 새 값으로 다시 기록(같은 batch)
      const logUsed = {};
      for (const [id, raw] of Object.entries(used)) {
        const qty = num(raw);
        const counted = closing.some(([cid]) => Number(cid) === Number(id));
        if (qty == null) continue; // 비운 칸 = 이번에 안 셈 → 손대지 않음
        if (!Number.isFinite(qty) || (qty < 0 && !counted)) return bad('사용량은 0 이상이어야 해요.');
        let item = await loadItem(db, id);
        if (!item) continue;
        const old = await all(db, `SELECT * FROM inv_tx WHERE deleted_at IS NULL AND daily_date = ? AND item_id = ? AND kind IN ('out', 'adjust')`, date, item.id);
        const back = round(old.reduce((a, t) => a - t.hospital_delta, 0)); // 앞서 이 날 반영한 소모(되돌릴 양)
        const change = round(back - qty); // 이 저장으로 마감일 병원재고가 바뀐 양
        const start = item.hospital_stock;
        // 한 날의 기록을 바꿀 때 재고는 한 번에 '차이만' 움직인다(되돌렸다 다시 빼는 두 단계면 중간에 0 밑으로 내려가 막힐 수 있음).
        // txStatements의 [재고 UPDATE, 기록 INSERT] 중 INSERT만 쓰고 재고 UPDATE는 차이 한 번으로.
        const rowOnly = (it2, t) => txStatements(db, it2, t)[1];
        const dS = old.map(t => db.prepare('UPDATE inv_tx SET deleted_at = ?, deleted_by = ? WHERE id = ?').bind(Date.now(), user, t.id));
        if (change) dS.push(db.prepare('UPDATE inv_items SET hospital_stock = round(hospital_stock + ?, 3), updated_at = ? WHERE id = ?').bind(change, Date.now(), item.id));
        const dItem = { ...item, hospital_stock: round(start + back) }; // 기록의 '기록 후 병원재고' = 시작 + 되돌림 − 새 소모
        // 센 마감재고는 메모에 '마감재고'를 붙여 둔다(뒤에 앞 날짜를 고쳐도 이 날 센 수량이 그대로 남게 하는 표시)
        const op = counted ? openOf[item.id] : undefined;
        if (op !== undefined) {
          const fix = round(op - ledgerOf[item.id]), use = round(qty + fix); // 사용량 = 고친 마감 전 재고 − 마감재고
          if (fix) dS.push(rowOnly(dItem, { date, kind: 'adjust', qty: Math.abs(fix), hospital_delta: fix, daily_date: date, memo: cancelFix[item.id] ? '마감 전 재고 고침 · 입고 취소 · 마감재고' : '마감 전 재고 고침 · 마감재고', by: user }));
          if (use > 0) dS.push(rowOnly({ ...dItem, hospital_stock: round(dItem.hospital_stock + fix) }, { date, kind: 'out', qty: use, hospital_delta: -use, daily_date: date, memo: '일일 마감 소모 · 마감재고', by: user }));
          if (!fix && !(use > 0)) dS.push(rowOnly(dItem, { date, kind: 'adjust', qty: 0, hospital_delta: 0, daily_date: date, memo: '일일 마감재고 확인', by: user }));
        }
        if (op === undefined && qty > 0) dS.push(rowOnly(dItem, { date, kind: 'out', qty, hospital_delta: -qty, daily_date: date, memo: counted ? '일일 마감 소모 · 마감재고' : '일일 마감 소모', by: user }));
        if (op === undefined && qty < 0) dS.push(rowOnly(dItem, { date, kind: 'adjust', qty: -qty, hospital_delta: -qty, daily_date: date, memo: '일일 마감재고 확인', by: user }));
        // 센 수량이 장부와 같아 바뀐 게 없어도 '이 날 셌음' 표시를 남긴다(0 기록, 입출고 내역에는 안 보임) — 앞 날짜를 고칠 때 이 날 수량을 지키는 기준
        if (op === undefined && qty === 0 && (counted || item.daily_mode === 'count')) dS.push(rowOnly(dItem, { date, kind: 'adjust', qty: 0, hospital_delta: 0, daily_date: date, memo: '일일 마감재고 확인', by: user }));
        // 앞 날짜를 나중에 적거나 고쳐도, 그 뒤 날짜에 이미 센 마감재고는 그대로(2026-11-09 점검): 바로 다음 '센 날'의 기록을 같은 양만큼 반대로 고친다.
        // 사용량 품목은 그 날 적은 사용량을 지키고 재고 차이만, 마감재고 품목은 사용량을 다시 계산(keepCountStmts)
        const lS = change ? await keepCountStmts(db, item.id, date, change, user, true) : [];
        // 재고가 줄어드는 쪽을 나중에(중간에 0 밑으로 내려가지 않게)
        stmts.push(...(change < 0 ? [...lS, ...dS] : [...dS, ...lS]));
        item = { ...item, hospital_stock: round(start + change - (lS.length ? change : 0)) };
        if (qty || back || counted) logUsed[item.name] = { used: qty, before: round(back), unit: item.stock_unit, ...(counted ? { left: num(Object.fromEntries(closing)[id]) } : {}) };
      }
      // 저장할 때마다 기록을 하나 더 남긴다(덮어쓰지 않음): 기록 기준일·작성자·작성일시·그때 적은 숫자(수정 전후 비교)
      stmts.push(db.prepare('INSERT INTO inv_daily_log (date, data, created_by, created_at) VALUES (?,?,?,?)')
        .bind(date, JSON.stringify({ patients, memo: body.status || null, items: logUsed }), user, Date.now()));
      await db.batch(stmts);
      return json({ ok: true });
    }

    // 월말 결제 입금 확인(2026-11-20 사용자: 원장님이 입금하면 팀장이 '결제 예정' 태그를 눌러 '결제 완료'로, 다시 누르면 되돌림)
    if (m === 'POST' && path === '/paid') {
      const vid = Number(body.vendor_id) || 0, month = String(body.month || '');
      if (!vid || !/^\d{4}-\d{2}$/.test(month)) return bad('업체와 달을 확인해 주세요.');
      const key = `paid:${vid}:${month}`;
      if (body.paid) await db.prepare('INSERT OR REPLACE INTO inv_meta (key, value) VALUES (?, ?)').bind(key, JSON.stringify({ date: kstToday(), by: user || null })).run();
      else await db.prepare('DELETE FROM inv_meta WHERE key = ?').bind(key).run();
      return json({ ok: true });
    }

    // ── 보고서 ──
    if (m === 'GET' && path === '/report') {
      const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : kstToday().slice(0, 7);
      // 2026-12-12 사용자 '중간 집계는 전월 같은 기간과 비교': to=YYYY-MM-DD(그 달 안)를 주면 그 날까지만 센다
      const until = url.searchParams.get('to') || '';
      return json(await monthReport(db, month, false, /^\d{4}-\d{2}-\d{2}$/.test(until) && until.startsWith(month) ? until : null));
    }
    // 보고서 마감·직접 등록 업무·다음 해 운영 계획(2026-12-12 사용자, 저장은 기존 inv_meta — 새 표 없음)
    //  close:YYYY-MM · close:YYYY = 마감 기록 목록(덧붙이기만, 지우거나 덮어쓰지 않음) / tasks = 직접 등록 업무 목록 / plan:YYYY = 그 해 운영 계획
    if (path === '/report-meta') {
      const okKey = k => /^(close:\d{4}(-\d{2})?|tasks|plan:\d{4})$/.test(k);
      if (m === 'GET') {
        const keys = String(url.searchParams.get('keys') || '').split(',').filter(okKey).slice(0, 20), out = {};
        for (const k of keys) { const r = await db.prepare('SELECT value FROM inv_meta WHERE key = ?').bind(`rep:${k}`).first(); try { out[k] = r ? JSON.parse(r.value) : null; } catch { out[k] = null; } }
        return json(out);
      }
      if (m === 'POST') {
        const key = String(body.key || '');
        if (!okKey(key)) return bad('저장할 곳을 확인해 주세요.');
        const v = body.value;
        if (JSON.stringify(v ?? null).length > 200000) return bad('내용이 너무 길어요.');
        if (key.startsWith('close:')) {
          if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('마감 내용을 확인해 주세요.');
          const r = await db.prepare('SELECT value FROM inv_meta WHERE key = ?').bind(`rep:${key}`).first();
          let list = []; try { list = r ? JSON.parse(r.value) : []; } catch { list = []; }
          if (!Array.isArray(list)) list = [];
          list.push({ ...v, at: Date.now(), by: user || null });
          await db.prepare('INSERT OR REPLACE INTO inv_meta (key, value) VALUES (?, ?)').bind(`rep:${key}`, JSON.stringify(list)).run();
          return json({ ok: true, value: list });
        }
        if (key === 'tasks' && !Array.isArray(v)) return bad('업무 목록을 확인해 주세요.');
        if (key.startsWith('plan:') && (!v || typeof v !== 'object' || Array.isArray(v))) return bad('운영 계획을 확인해 주세요.');
        await db.prepare('INSERT OR REPLACE INTO inv_meta (key, value) VALUES (?, ?)').bind(`rep:${key}`, JSON.stringify(v)).run();
        return json({ ok: true, value: v });
      }
    }
    if (m === 'GET' && path === '/year-total') {
      // 앱 기록이 없는 해의 지출 합계(거래명세표 합계, inv_meta 'year_total:YYYY') — 연말 보고 '작년' 비교
      const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : '';
      const row = year ? await db.prepare(`SELECT value FROM inv_meta WHERE key = ?`).bind(`year_total:${year}`).first() : null;
      let v = null; try { v = row ? JSON.parse(row.value) : null; } catch { v = null; }
      return json(v && Number.isFinite(Number(v.amount)) ? { year, amount: Math.round(Number(v.amount)), range: v.range || null, ...(v.full ? { full: true } : {}) } : { year, amount: null });
    }
    if (m === 'GET' && path === '/buy-year') {
      // 전년도 대비 구매 현황(2026-12-12 사용자): 그 해 달마다 일반·선결제·총 구매금액(월말 보고와 같은 계산 monthReport) — to=YYYY-MM-DD면 그 날까지만(뒤 달은 null)
      const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : '';
      if (!year) return bad('연도를 확인해 주세요.');
      const to = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('to') || '') && url.searchParams.get('to').startsWith(year) ? url.searchParams.get('to') : null;
      const months = [];
      for (let i = 1; i <= 12; i++) {
        const mo = `${year}-${String(i).padStart(2, '0')}`;
        if (to && mo > to.slice(0, 7)) { months.push(null); continue; }
        const r = await monthReport(db, mo, true, to && to.startsWith(mo) ? to : null);
        months.push({ month: mo, general: r.spend_general, prepaid: r.spend_prepaid, total: r.spend_total });
      }
      return json({ year, to, months });
    }
    if (m === 'GET' && path === '/year-use') {
      // 연말 재고·사용량(2026-12-25 사용자 문서 '연말 집계 로직 최종 수정'): 소진율 = 연간 사용량 ÷ (기초 재고 + 연간 입고(지난 기록 포함)) — 계산만(새 표 없음)
      const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : kstToday().slice(0, 4);
      const from = `${year}-01-01`, to = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('to') || '') && url.searchParams.get('to').startsWith(year) ? url.searchParams.get('to') : `${year}-12-31`;
      // 하루 평균 분모(2026-12-25 사용자 문서 7번): 연간 사용량 ÷ 집계 기간 진료일 — 이월 품목은 1/1부터, 첫 해·새 품목은 최초 기록 달 1일부터, 집계 마감일(오늘을 넘지 않음)까지,
      // 빨간 날(일요일·공휴일)과 병원휴무(staff_day_status clinic_off) 제외
      const today = kstToday(), cut = to < today ? to : today;
      const lastDaily = (await one(db, `SELECT max(date) AS d FROM inv_daily WHERE date BETWEEN ? AND ?`, from, to))?.d || null;
      let offSet = new Set();
      try { offSet = new Set((await all(db, `SELECT work_date FROM staff_day_status WHERE status = 'clinic_off' AND work_date BETWEEN ? AND ?`, from, cut)).map(r => r.work_date)); } catch { /* 표가 없으면 빨간 날만 */ }
      const clinicDays = (a, z) => { let n = 0; for (let d = new Date(`${a}T00:00:00Z`); d.toISOString().slice(0, 10) <= z; d.setUTCDate(d.getUTCDate() + 1)) { const k = d.toISOString().slice(0, 10); if (!isRedDay(k) && !offSet.has(k)) n++; } return n; };
      // 사용량 검증(2026-12-13 사용자): 그 해 사용 기록을 한 줄씩 다시 읽어 달별 합계·중복·단위·기간 의심 줄(읽기만) + 집계에서 빠진 출고 건수
      const outs = await all(db, `SELECT t.item_id, t.date, t.daily_date, t.qty, t.hospital_delta, t.memo FROM inv_tx t JOIN inv_items i ON i.id = t.item_id
        WHERE t.deleted_at IS NULL AND t.kind = 'out' AND t.date BETWEEN ? AND ? AND i.daily_mode IS NOT NULL AND (i.price IS NULL OR i.price <> 0)`, from, to);
      const chk = useCheck(outs);
      const recUsed = new Map();
      for (const o of outs) recUsed.set(o.item_id, (recUsed.get(o.item_id) || 0) + (o.qty || 0));
      // 연간 사용량 = invFlow.yearUse(지난 기록 포함·기초 재고 이월·첫 해는 첫 재고조사 기준) · 달별(months)은 월말 보고와 같은 flowUse — 두 값은 합치지 않고 검증에만 견줌
      const mp = Array.from({ length: 12 }, (_, i) => { const mf = `${year}-${String(i + 1).padStart(2, '0')}-01`, ml = `${year}-${String(i + 1).padStart(2, '0')}-${String(new Date(Date.UTC(+year, i + 1, 0)).getUTCDate()).padStart(2, '0')}`;
        return { key: String(i), from: mf, to: ml < to ? ml : to }; }).filter(p => p.from <= to);
      const fl = await flowUse(db, mp, all);
      const yu = await yearUse(db, from, to, all);
      const pdays = await all(db, `SELECT date, json_extract(extra, '$.modeling_people') AS n FROM inv_daily WHERE date BETWEEN ? AND ? AND json_extract(extra, '$.modeling_people') IS NOT NULL`, from, cut);
      const peopleIn = (a, b) => { const r = pdays.filter(d => d.date >= a && d.date <= b); return r.length ? r.reduce((t, d) => t + (Number(d.n) || 0), 0) : null; };
      const ex = await one(db, `SELECT sum(CASE WHEN i.daily_mode IS NULL THEN 1 ELSE 0 END) AS nondaily, sum(CASE WHEN i.daily_mode IS NOT NULL AND i.price = 0 THEN 1 ELSE 0 END) AS sample
        FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.kind = 'out' AND t.date BETWEEN ? AND ?`, from, to);
      return json({ year, to, cut, excluded: { nondaily: ex?.nondaily || 0, sample: ex?.sample || 0 }, rec_to: lastDaily || cut,
        items: [...yu.values()].map(y => { const c = chk.get(y.id);
          const recFrom = y.mode === 'carry' ? from : y.partial ? y.partial : y.first_date ? `${y.first_date.slice(0, 7)}-01` : null;
          const days = recFrom && recFrom <= cut ? clinicDays(recFrom, cut) : null;
          const checks = [...y.checks]; if (y.used != null && !days) checks.push({ kind: 'days_zero' });
          const months = Array.from({ length: 12 }, (_, i) => fl.get(String(i))?.get(y.id)?.used ?? 0);
          // 모델링팩 하루 평균 = 적어 둔 사용 인원(명) ÷ 같은 진료일(2026-12-25 사용자 '가' — 재고는 kg 그대로)
          const people = /모델링/.test(y.name || '') && recFrom && recFrom <= cut ? peopleIn(recFrom, cut) : null;
          return { ...y, checks, people, rec_used: round(recUsed.get(y.id) || 0), has_before: y.mode === 'carry', rec_from: recFrom, clinic_days: days, months, rows: c ? c.rows : 0, flags: c ? c.flags : [] }; }) });
    }
    if (m === 'GET' && path === '/report-year') {
      const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : kstToday().slice(0, 4);
      if (url.searchParams.get('tables')) return json({ year, vendor_bal: await balTable(db, `${year}-01-01`, `${year}-12-31`), keep: await keepTable(db, `${year}-01-01`, `${year}-12-31`) }); // 연말 보고 화면은 표 두 개만
      const months = [];
      for (let i = 1; i <= 12; i++) months.push(await monthReport(db, `${year}-${String(i).padStart(2, '0')}`, true));
      return json({ year, months, vendor_bal: await balTable(db, `${year}-01-01`, `${year}-12-31`), keep: await keepTable(db, `${year}-01-01`, `${year}-12-31`) });
    }
    return bad('요청한 기능을 찾을 수 없어요.', 404);
  } catch (e) {
    if (String(e?.message || e).includes('INV_NEGATIVE')) return bad('재고가 0보다 적어질 수 없어요. 먼저 재고를 확인해 주세요.', 409);
    if (/UNIQUE.*inv_requests/i.test(String(e?.message || e))) return bad('다른 기기에서 같은 주문을 방금 받았어요. 새로고침해 주세요.', 409);
    return json({ error: '재고 자료를 처리하지 못했어요.', detail: String(e?.message || e).slice(0, 300) }, 500);
  }
}

// 업체 보관 잔량이 어느 결제에서 왔는지(먼저 결제한 것부터 씀): 품목마다 기록을 날짜 순으로 따라가며 늘어난 몫(선결제 구매·업체 보관 입고·잔량 고침)을 쌓고,
// 업체 보관에서 가져온 기록이 앞 몫부터 꺼내 쓴다. 기록 없이 들어온 처음 잔량(예전 자료)은 '이전 잔량'.
async function keepSources(db, itemIds) {
  const out = new Map();
  for (const id of itemIds) {
    const it = await one(db, 'SELECT vendor_stock FROM inv_items WHERE id = ?', id);
    const txs = await all(db, `SELECT t.id, t.date, t.kind, t.vendor_delta, t.order_id, o.ordered_at, v.pay_timing, v.payment_method,
        (SELECT min(f.id) FROM inv_tx f WHERE f.order_id = t.order_id AND f.kind = 'in' AND f.deleted_at IS NULL) AS first_id,
        (SELECT f.date FROM inv_tx f WHERE f.order_id = t.order_id AND f.kind = 'in' AND f.deleted_at IS NULL ORDER BY f.id LIMIT 1) AS first_date
      FROM inv_tx t JOIN inv_items i ON i.id = t.item_id LEFT JOIN inv_vendors v ON v.id = i.vendor_id LEFT JOIN inv_orders o ON o.id = t.order_id
      WHERE t.item_id = ? AND t.deleted_at IS NULL AND t.vendor_delta <> 0 ORDER BY t.date, t.id`, id);
    const lots = [];
    const opening = round((it?.vendor_stock || 0) - txs.reduce((a, t) => a + t.vendor_delta, 0));
    if (opening > 0) lots.push({ date: null, kind: 'old', left: opening, tx: null });
    for (const t of txs) {
      if (t.vendor_delta > 0) {
        if (t.kind === 'prepaid_buy') lots.push({ date: t.date, kind: 'prepaid', left: t.vendor_delta, tx: t.id });
        else if (t.kind === 'in') { // 일반 품목 업체 보관: 결제한 날 = 주문 시 결제면 주문일, 아니면 결제금액이 걸린 첫 입고일
          const atOrder = timingOf(t) === 'order' && t.ordered_at;
          lots.push({ date: atOrder ? t.ordered_at : t.first_date || t.date, kind: 'paid', left: t.vendor_delta, tx: t.first_id || t.id });
        } else lots.push({ date: t.date, kind: 'fix', left: t.vendor_delta, tx: null });
        continue;
      }
      let need = -t.vendor_delta; const used = [];
      while (need > 0.0005 && lots.length) {
        const l = lots[0], q = Math.min(l.left, need);
        used.push({ date: l.date, kind: l.kind, qty: round(q), tx: l.tx });
        l.left = round(l.left - q); need = round(need - q);
        if (l.left <= 0.0005) lots.shift();
      }
      if (t.kind === 'prepaid_in') out.set(t.id, used);
    }
  }
  // 결제 기록에 올린 명세서 사진(누르면 그 결제의 명세서)
  const ids = [...new Set([...out.values()].flat().map(u => u.tx).filter(Boolean))];
  const photos = ids.length ? await all(db, `SELECT tx_id, group_concat(invoice_id) AS ids FROM inv_invoice_links WHERE tx_id IN (${ids.map(() => '?').join(',')}) GROUP BY tx_id`, ...ids) : [];
  for (const list of out.values()) for (const u of list) u.invoice_ids = photos.find(p => p.tx_id === u.tx)?.ids || null;
  return out;
}

// 업체 보관 재고(수량, 2026-11-19 사용자): 기간 안 총 구매 수량(선결제 구매 + 업체 보관을 남긴 일반 입고의 전체 수량) · 병원 입고(업체 보관에서 입고 + 그 일반 입고의 병원 몫) · 기간 말 업체 보관 남은 수량.
async function keepTable(db, from, to) {
  const rng = `t.date BETWEEN '${from}' AND '${to}'`;
  const rows = await all(db, `SELECT i.id, i.name, i.stock_unit, i.prepaid,
      coalesce(sum(CASE WHEN ${rng} AND t.kind = 'prepaid_buy' THEN t.vendor_delta WHEN ${rng} AND t.kind = 'in' AND t.vendor_delta > 0 THEN t.qty + t.bonus_qty + t.vendor_delta ELSE 0 END), 0) AS bought,
      coalesce(sum(CASE WHEN ${rng} AND t.kind = 'prepaid_in' THEN -t.vendor_delta WHEN ${rng} AND t.kind = 'in' AND t.vendor_delta > 0 THEN t.qty + t.bonus_qty ELSE 0 END), 0) AS to_hospital,
      round(i.vendor_stock - coalesce((SELECT sum(t2.vendor_delta) FROM inv_tx t2 WHERE t2.item_id = i.id AND t2.deleted_at IS NULL AND t2.date > '${to}'), 0), 3) AS left_qty
    FROM inv_items i LEFT JOIN inv_tx t ON t.item_id = i.id AND t.deleted_at IS NULL AND t.cancelled_at IS NULL
    WHERE i.active = 1 GROUP BY i.id ORDER BY i.prepaid DESC, i.sort, i.id`);
  return rows.map(r => ({ ...r, bought: round(r.bought), to_hospital: round(r.to_hospital), left_qty: round(r.left_qty) })).filter(r => r.bought || r.to_hospital || r.left_qty);
}
const PAID_AT_ORDER = `(coalesce(v.pay_timing, '') = 'order' OR (coalesce(v.pay_timing, '') NOT IN ('order', 'month') AND (coalesce(v.payment_method, '') LIKE '%카드%' OR coalesce(v.payment_method, '') LIKE '%온라인%' OR coalesce(v.payment_method, '') LIKE '%홈페이지%')))`;
async function monthReport(db, month, brief = false, until = null) {
  const from = `${month}-01`, to = until || `${month}-31`;
  // 결제 시점 기준(2026-11-11 사용자): 카드·온라인결제 업체는 주문할 때 결제 → 주문일 달에, 계좌이체·방문결제(그 밖)는 월말 결제 → 입고일 달에.
  // 같은 결제를 두 번 세지 않게 카드·온라인 주문으로 받은 입고 기록의 금액은 빼고 주문 금액으로 한 번만 센다. 선결제는 결제 기록 날짜.
  const pays = [
    ...await all(db, `SELECT i.vendor_id, o.amount, o.ordered_at AS pay_date FROM inv_orders o JOIN inv_items i ON i.id = o.item_id LEFT JOIN inv_vendors v ON v.id = i.vendor_id
      WHERE o.prepaid = 0 AND o.status <> 'cancelled' AND o.amount > 0 AND o.ordered_at BETWEEN ? AND ? AND ${PAID_AT_ORDER}`, from, to),
    ...await all(db, `SELECT i.vendor_id, t.amount, t.date AS pay_date FROM inv_tx t JOIN inv_items i ON i.id = t.item_id LEFT JOIN inv_orders o ON o.id = t.order_id LEFT JOIN inv_vendors v ON v.id = i.vendor_id
      WHERE t.deleted_at IS NULL AND t.kind = 'in' AND t.amount > 0 AND t.date BETWEEN ? AND ? AND NOT (o.id IS NOT NULL AND o.prepaid = 0 AND ${PAID_AT_ORDER})`, from, to),
  ];
  // 팀장 결제 업체(pay_timing 'leader')는 보고서 줄에는 보이되 병원 지출·결제 합계에서 뺀다(2026-11-20 사용자)
  const leaderIds = new Set((await all(db, `SELECT id FROM inv_vendors WHERE pay_timing = 'leader'`)).map(r => r.id));
  const isLeaderPay = r => leaderIds.has(r.vendor_id);
  const generalPaid = pays.filter(r => !isLeaderPay(r)).reduce((a, r) => a + (r.amount || 0), 0);
  const leaderPrepaid = leaderIds.size ? (await one(db, `SELECT coalesce(sum(t.amount), 0) AS n FROM inv_tx t JOIN inv_items i ON i.id = t.item_id JOIN inv_vendors v ON v.id = i.vendor_id
    WHERE t.deleted_at IS NULL AND t.kind = 'prepaid_buy' AND v.pay_timing = 'leader' AND t.date BETWEEN ? AND ?`, from, to))?.n || 0 : 0;
  // 업체 잔액 차감(2026-11-19): 구매 금액이 잡히는 달에 같이 빼서 '실제 결제 금액'으로(같은 돈을 두 번 세지 않게)
  const usedBy = await usedInPeriod(db, from, to);
  const balUsed = [...usedBy.values()].reduce((a, n) => a + n, 0);
  const refund = await one(db, `SELECT coalesce(sum(amount), 0) AS n FROM inv_vendor_bal WHERE kind = 'refund' AND deleted_at IS NULL AND date BETWEEN ? AND ?`, from, to);
  const spend = await one(db, `SELECT
      coalesce(sum(CASE WHEN kind = 'prepaid_buy' THEN amount END), 0) AS prepaid,
      sum(CASE WHEN kind IN ('in','prepaid_in') AND cancelled_at IS NULL THEN 1 ELSE 0 END) AS in_count,
      sum(CASE WHEN kind IN ('in','prepaid_buy') AND amount > 0 AND invoice = 0 AND NOT EXISTS (SELECT 1 FROM inv_invoice_links l WHERE l.tx_id = inv_tx.id) THEN 1 ELSE 0 END) AS no_invoice,
      sum(CASE WHEN kind = 'in' AND amount IS NULL THEN 1 ELSE 0 END) AS no_amount
    FROM inv_tx WHERE deleted_at IS NULL AND date BETWEEN ? AND ?`, from, to);
  const days = await one(db, `SELECT coalesce(sum(patients), 0) AS patients, sum(CASE WHEN patients > 0 THEN 1 ELSE 0 END) AS open_days, count(*) AS record_days FROM inv_daily WHERE date BETWEEN ? AND ?`, from, to);
  // 사용량 = 그 달 시작 재고 + 그 달 입고 − 그 달 끝 재고(2026-12-25 사용자 '모든 재고 계산을 그렇게', invFlow.js) — 일일재고 품목만, 0원 샘플 뺌(그대로)
  const flow = (await flowUse(db, [{ key: 'm', from, to }], all)).get('m');
  const usage = (await all(db, `SELECT id, name, stock_unit FROM inv_items WHERE daily_mode IS NOT NULL AND (price IS NULL OR price <> 0) ORDER BY sort, id`))
    .filter(i => flow.get(i.id)?.used != null && Math.abs(flow.get(i.id).used) > 1e-9).map(i => ({ ...i, used: flow.get(i.id).used, since: flow.get(i.id).since }));
  // 영업일 = 피부관리 인원이 있는 날. 인원을 안 적은 달(성과 미입력)은 일일재고를 적은 날로(사용량이 있는데 '기록 없음'으로 보이지 않게)
  const openDays = days.open_days || days.record_days || 0;
  // 모델링팩 사용 인원 합(일일재고 '사용 인원', 적은 날만 — 안 적은 달은 null)
  const mp = await one(db, `SELECT count(*) AS c, coalesce(sum(json_extract(extra, '$.modeling_people')), 0) AS n FROM inv_daily WHERE date BETWEEN ? AND ? AND json_extract(extra, '$.modeling_people') IS NOT NULL`, from, to);
  const off = await leaderOffPatients(db, from, to); // 팀장이 근무하지 않은 날의 재고체크 총 피부관리 인원(보고서 피부관리 인원 = 성과표 + 이것)
  const out = {
    month, spend_total: generalPaid + (spend.prepaid || 0) - leaderPrepaid - balUsed, spend_buy: generalPaid + (spend.prepaid || 0) - leaderPrepaid, bal_used: balUsed, bal_refund: Math.round(refund?.n || 0),
    spend_general: generalPaid, spend_prepaid: (spend.prepaid || 0) - leaderPrepaid,
    in_count: spend.in_count || 0, no_invoice: spend.no_invoice || 0, no_amount: spend.no_amount || 0, patients: days.patients || 0, open_days: openDays, off_patients: off ? off.patients : null, off_days: off ? off.days : null,
    usage: usage.map(u => ({ ...u, used: round(u.used), per_day: openDays ? Math.round((u.used / openDays) * 10) / 10 : null, ...(/모델링/.test(u.name) ? { people: mp?.c ? mp.n : null } : {}) })),
  };
  if (brief) return out;
  // 결제 내역(2026-11-12 사용자: 원장님 제출용, 모든 업체를 결제 시점별로 · 결제 상태는 자동 — 주문 시 = 결제 완료, 월말 = 그 달 말까지 결제 예정 → 다음 달부터 결제 완료)
  const prepaidPays = await all(db, `SELECT i.vendor_id, t.amount, t.date AS pay_date FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.kind = 'prepaid_buy' AND t.amount > 0 AND t.date BETWEEN ? AND ?`, from, to);
  // 병원으로 들어온 물건(0원·업체 보관에서 입고 포함) + 선결제 결제 — 업체별 표의 품목 줄(2026-11-12 사용자 '그 달에 거래한 업체는 무조건, 0원도 표시')
  const ins = await all(db, `SELECT i.vendor_id, t.id, t.date, t.item_id, t.kind, t.qty, t.bonus_qty, t.vendor_delta, t.amount, t.invoice, i.name AS item_name, i.stock_unit,
      (SELECT group_concat(l.invoice_id) FROM inv_invoice_links l WHERE l.tx_id = t.id) AS invoice_ids FROM inv_tx t JOIN inv_items i ON i.id = t.item_id
    WHERE t.deleted_at IS NULL AND t.cancelled_at IS NULL AND t.daily_date IS NULL AND (t.kind IN ('in','prepaid_in') OR (t.kind = 'prepaid_buy' AND (t.vendor_delta > 0 OR t.memo LIKE '지난 기록%'))) AND t.date BETWEEN ? AND ? ORDER BY t.date, t.id`, from, to);
  const byVendor = new Map();
  for (const r of [...pays, ...prepaidPays]) { const k = r.vendor_id ?? 0; const b = byVendor.get(k) || { amount: 0, dates: new Set() }; b.amount += r.amount || 0; b.dates.add(r.pay_date); byVendor.set(k, b); }
  // 결제 방법이 바뀐 업체(method_from = 새 방법이 시작되는 달)는 그 전 달 보고서에 예전 방법으로(2026-11-20 사용자: 중외 11월까지 계좌입금, 12월부터 온라인)
  const allV = (await all(db, 'SELECT * FROM inv_vendors ORDER BY sort, id')).map(v => (v.method_from && month < v.method_from && v.prev_payment_method ? { ...v, payment_method: v.prev_payment_method, pay_timing: v.prev_pay_timing } : v));
  // 업체 잔액 환급 입금(2026-11-20 사용자 '월말·연말 5번에 넣어줘'): 그 달 환급 입금을 업체 줄에 같이(결제금액·합계는 그대로)
  const balWhy = new Map((await all(db, `SELECT vendor_id, group_concat(DISTINCT reason) AS r FROM inv_vendor_bal WHERE kind = 'add' AND deleted_at IS NULL GROUP BY vendor_id`)).map(r => [r.vendor_id, r.r]));
  const refundRows = await all(db, `SELECT vendor_id, date, amount FROM inv_vendor_bal WHERE kind = 'refund' AND deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY date, id`, from, to);
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const WHEN = { order: '결제 시 배송', month: '월말 결제' };
  const paidMarks = new Map((await all(db, `SELECT key, value FROM inv_meta WHERE key LIKE ?`, `paid:%:${month}`)).map(r => [Number(r.key.split(':')[1]), r.value]));
  const rowsOf = v => {
    const leader = v.pay_timing === 'leader';
    const b = byVendor.get(v.id ?? 0), timing = leader ? 'leader' : timingOf(v), used = usedBy.get(v.id) || 0, amount = (b?.amount || 0) - used; // 결제금액 = 실제 결제(잔액 차감 뺌)
    const mine = ins.filter(r => (r.vendor_id ?? 0) === (v.id ?? 0)), vin = mine.filter(r => r.kind !== 'prepaid_buy');
    const bank = /계좌|이체|입금/.test(v.payment_method || '');
    return { vendor_id: v.id ?? 0, name: v.name, company: v.company || null, payment_method: v.payment_method, timing, when: WHEN[timing] || '결제 시점 미정', amount,
      pay_dates: !amount ? [] : timing === 'month' ? [lastDay] : [...b.dates].sort(),
      in_dates: [...new Set(vin.map(r => r.date))].sort(), in_items: new Set(vin.map(r => r.item_id)).size,
      // 원장님 보고용 표기(2026-11-12 사용자): 주문 시 결제 = 결제 완료, 월말 결제 = '이달 말까지 결제 예정'(날짜가 지나도 보고서 표기는 그대로)
      bal_reason: used ? (balWhy.get(v.id) || null) : null,
      refunds: refundRows.filter(r => r.vendor_id === v.id).map(r => ({ date: r.date, amount: Math.round(r.amount) })),
      // 월말 결제는 입금 확인을 누르면 결제 완료(paid_mark), 팀장 결제는 '팀장 결제'(합계에서 뺌)
      status: !amount ? (used ? '잔액 차감' : '결제 없음') : leader ? '팀장 결제' : timing === 'order' ? '결제 완료' : timing === 'month' ? (paidMarks.has(v.id) ? '결제 완료' : '결제 예정') : '—', bal_used: used,
      can_mark: !leader && timing === 'month' && amount > 0, paid_mark: paidMarks.has(v.id),
      lines: mine.map(r => ({ date: r.date, item: r.item_name, qty: r.kind === 'prepaid_buy' ? (r.vendor_delta || round(r.qty + (r.bonus_qty || 0))) : round(r.qty + (r.kind === 'in' ? r.bonus_qty || 0 : 0)), unit: r.stock_unit,
        // 명세서(2026-11-12 사용자 '5번에 명세서 이미지 표기'): 사진이 있으면 등록(눌러서 봄), 예전 앱 받음도 등록, 돈이 나간 줄인데 없으면 미등록, 0원 줄은 —
        invoice_ids: r.invoice_ids || null, invoice: r.invoice_ids || r.invoice ? 'done' : r.amount > 0 ? 'missing' : 'none',
        note: r.kind === 'prepaid_buy' ? '선결제' : r.kind === 'prepaid_in' ? '업체 보관에서 입고' : r.kind === 'in' && r.vendor_delta > 0 ? `업체 보관 ${fmtNum(r.vendor_delta)}` : null })),
      ...(bank ? { holder: v.holder || null, bank: v.bank || null, account: v.account || null } : {}) };
  };
  out.payments = [...allV.filter(v => v.active || byVendor.has(v.id) || refundRows.some(r => r.vendor_id === v.id)).map(rowsOf), ...(byVendor.has(0) ? [rowsOf({ id: 0, name: '업체 미지정', payment_method: null })] : [])];
  out.pay_done = out.payments.filter(p => p.status === '결제 완료').reduce((a, p) => a + p.amount, 0);
  out.pay_due = out.payments.filter(p => p.status === '결제 예정').reduce((a, p) => a + p.amount, 0);
  out.pay_leader = out.payments.filter(p => p.status === '팀장 결제').reduce((a, p) => a + p.amount, 0);
  out.vendor_bal = await balTable(db, from, to);
  out.keep = await keepTable(db, from, to);
  out.inbound = await all(db, `SELECT t.date, t.kind, t.qty, t.bonus_qty, t.amount, t.invoice, t.memo, t.cancelled_at, t.cancel_reason, v.bank, v.account, v.holder, i.name AS item_name, i.stock_unit, v.name AS vendor_name, v.payment_method
    FROM inv_tx t JOIN inv_items i ON i.id = t.item_id LEFT JOIN inv_vendors v ON v.id = i.vendor_id
    WHERE t.deleted_at IS NULL AND t.kind IN ('in','prepaid_buy','prepaid_in') AND t.date BETWEEN ? AND ? ORDER BY t.date, t.id`, from, to);
  // 지난달 보고서의 재고·업체 보관 잔량은 그 달 말 기준(지금 재고 − 그 뒤 기록 증감). 이번 달은 지금 그대로. (2026-11-11 사용자 '보고서 재고 수량이 원본 기록과 일치')
  const after = `round(hospital_stock - coalesce((SELECT sum(t.hospital_delta) FROM inv_tx t WHERE t.item_id = inv_items.id AND t.deleted_at IS NULL AND t.date > ?), 0), 3)`;
  const afterV = `round(vendor_stock - coalesce((SELECT sum(t.vendor_delta) FROM inv_tx t WHERE t.item_id = inv_items.id AND t.deleted_at IS NULL AND t.date > ?), 0), 3)`;
  out.as_of = to < kstToday() ? `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}` : null; // 그 달 진짜 마지막 날(2026-12-01 11월이 지난달이 되며 11-31로 보이던 것)
  out.prepaid = await all(db, `SELECT id, name, stock_unit, ${afterV} AS vendor_stock, ${after} AS hospital_stock FROM inv_items WHERE active = 1 AND prepaid = 1 ORDER BY sort, id`, to, to);
  // 최근 재고조사일(2026-12-12 사용자): 그 기간 끝까지 일일재고를 저장한 마지막 날(inv_daily_log, 날짜 색인)
  out.count_date = (await one(db, `SELECT max(date) AS d FROM inv_daily_log WHERE date <= ?`, to))?.d || null;
  out.until = until;
  out.stock = await all(db, `SELECT id, name, stock_unit, ${after} AS hospital_stock, min_stock, price, pack_qty, order_unit FROM inv_items WHERE active = 1 AND daily_mode IS NOT NULL AND (price IS NULL OR price <> 0) ORDER BY sort, id`, to); // 샘플(0원) 뺌
  return out;
}
