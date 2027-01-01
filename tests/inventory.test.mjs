import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleApi } from '../worker/index.js';

function d1(sqlite) {
  return {
    prepare(sql) { const s = sqlite.prepare(sql); const b = (...v) => ({
      async first() { return s.get(...v) ?? null; }, async all() { return { results: s.all(...v) }; },
      async run() { return { meta: { changes: s.run(...v).changes } }; },
    }); return { bind: b, ...b() }; },
    // D1 batch는 한 트랜잭션: 하나라도 실패하면 모두 되돌린다
    async batch(list) { sqlite.exec('BEGIN'); try { const r = []; for (const s of list) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
    async exec(sql) { sqlite.exec(sql); },
  };
}
function env(o = {}) { const inv = new DatabaseSync(':memory:'); return { inv, INV_DB: d1(inv), DB: d1(new DatabaseSync(':memory:')), SKIP_OLD_DAILY_FIX: !o.oldDailyFix }; }
const authH = () => new Headers({ Origin: 'https://site.test', 'oai-authenticated-user-id': 'u1', 'oai-authenticated-user-email': 'u1@test.invalid' });
async function call(e, path, method = 'GET', body) {
  const h = authH();
  if (body) h.set('Content-Type', 'application/json');
  const r = await handleApi(new Request(`https://site.test/api/inventory${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), e);
  return { status: r.status, data: await r.json() };
}
const item = (e, name) => e.inv.prepare('SELECT * FROM inv_items WHERE name = ?').get(name);

test('starts with the confirmed price list; old app numbers come in once from a file', async () => {
  const e = env();
  const s = await call(e, '/state');
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.imported, null);
  const by = n => s.data.items.find(i => i.name === n);
  assert.equal(by('GA30%').price, 47272);
  assert.equal(s.data.items.find(i => i.id === 3001).price, null); // 단가 미확인은 0원으로 바꾸지 않음(알라딘 필링은 2026-11-11 단가 받음)
  assert.equal(by('면봉').price, null);
  assert.deepEqual(by('이온토P').options.map(o => [o.qty, o.amount]), [[1, 7000], [50, 350000]]);
  assert.deepEqual(by('카프리가스').options.map(o => [o.qty, o.amount]), [[1, 44000], [5, 220000]]);
  assert.equal(s.data.vendors.length, 16);
  assert.equal(s.data.vendors.find(v => v.name === '하라셀').contact, null); // 연락처는 공개 코드에 없음
  // 예전 자료 넣기
  const pack = by('보관용 3종 시트팩');
  assert.equal((await call(e, '/import', 'POST', { step: 'rows', table: 'inv_items', rows: [] })).status, 400); // start 먼저
  assert.equal((await call(e, '/import', 'POST', { step: 'start' })).status, 200);
  await call(e, '/import', 'POST', { step: 'rows', table: 'inv_vendors', rows: [{ id: 4, name: '하라셀', contact: '010-0000-0000', bogus: 1 }] });
  await call(e, '/import', 'POST', { step: 'rows', table: 'inv_items', rows: [{ ...pack, options: undefined, hospital_stock: 6, vendor_stock: 300 }] });
  await call(e, '/import', 'POST', { step: 'rows', table: 'inv_tx', rows: [{ id: 1, date: '2026-10-01', kind: 'in', item_id: pack.id, qty: 6, amount: 264000, hospital_delta: 6, invoice: 1 }] });
  await call(e, '/import', 'POST', { step: 'rows', table: 'inv_daily', rows: [{ date: '2026-10-01', patients: 19 }] });
  assert.equal((await call(e, '/import', 'POST', { step: 'rows', table: 'users', rows: [{}] })).status, 400); // 정해진 표만
  await call(e, '/import', 'POST', { step: 'finish', label: 'old-app-data.json' });
  const after = await call(e, '/state');
  assert.ok(after.data.imported);
  assert.deepEqual([after.data.items[0].hospital_stock, after.data.items[0].vendor_stock], [6, 300]);
  assert.equal(after.data.vendors[0].contact, '010-0000-0000');
  const oct = await call(e, '/report?month=2026-10');
  assert.deepEqual([oct.data.patients, oct.data.spend_general], [19, 264000]);
  assert.equal((await call(e, '/import', 'POST', { step: 'start' })).status, 409); // 한 번만
});

test('general purchase: the chosen condition sets the price, only the arrived quantity enters stock, bonus is free', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '이온토P');
  const box = e.inv.prepare('SELECT id FROM inv_options WHERE item_id = ? AND qty = 50').get(it.id);
  const opt = (await call(e, '/options', 'POST', { item_id: it.id, label: '10+1 행사', qty: 10, bonus_qty: 1, amount: 70000 })).data.items.find(i => i.id === it.id).options.find(o => o.label === '10+1 행사');
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 2 })).status, 200);
  const order = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
  assert.deepEqual([order.qty, order.bonus_qty, order.amount], [20, 2, 140000]);
  // 22개 올 예정이었지만 21개 도착 → 병원재고 +21, 결제금액은 그대로
  assert.equal((await call(e, '/receive', 'POST', { order_id: order.id, actual_qty: 21, date: '2026-11-09' })).status, 200);
  assert.equal(item(e, '이온토P').hospital_stock, it.hospital_stock + 21);
  const tx = e.inv.prepare(`SELECT * FROM inv_tx WHERE order_id = ?`).get(order.id);
  assert.deepEqual([tx.amount, tx.hospital_delta, tx.vendor_delta], [140000, 21, 0]);
  // 박스 단위 조건은 등록된 구성수량 50으로 계산
  await call(e, '/orders', 'POST', { item_id: it.id, option_id: box.id, count: 1 });
  assert.equal((await call(e, '/state')).data.orders.find(o => o.option_id === box.id).qty, 50);
  // 입고 삭제 → 병원재고 다시 차감, 주문은 받기 전으로
  assert.equal((await call(e, `/tx/${tx.id}`, 'DELETE')).status, 200);
  assert.equal(item(e, '이온토P').hospital_stock, it.hospital_stock);
  assert.equal(e.inv.prepare('SELECT status FROM inv_orders WHERE id = ?').get(order.id).status, 'ordered');
});

test('prepaid: paying creates the keep balance, receive confirm deducts it and adds hospital stock together', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  await call(e, '/adjust', 'POST', { item_id: it.id, vendor_stock: 300, hospital_stock: it.hospital_stock, date: '2026-11-09' });
  assert.equal(item(e, '보관용 3종 시트팩').vendor_stock, 300);
  // 사용자 예시: 킵잔량 300 sheet, 실제 도착 200 → 남은 킵잔량 100, 병원재고 +200
  const r = await call(e, '/receive', 'POST', { from_prepaid: true, item_id: it.id, actual_qty: 200, date: '2026-11-09' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [100, it.hospital_stock + 200]);
  const inTx = e.inv.prepare(`SELECT * FROM inv_tx WHERE kind = 'prepaid_in' ORDER BY id DESC`).get();
  assert.equal(inTx.amount, 0); // 추가 결제 없음
  // 잔량보다 많이는 못 받음
  assert.equal((await call(e, '/receive', 'POST', { from_prepaid: true, item_id: it.id, actual_qty: 101 })).status, 400);
  // 선결제 구매: 결제 시 잔량 생성, 병원재고는 그대로
  const opt = e.inv.prepare(`SELECT id FROM inv_options WHERE item_id = ? AND qty = 500`).get(it.id);
  await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 1, date: '2026-11-09' });
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [600, it.hospital_stock + 200]);
  const nov = await call(e, '/report?month=2026-11');
  assert.equal(nov.data.spend_prepaid, 500000);
  assert.equal(nov.data.prepaid.find(p => p.id === it.id).vendor_stock, 600); // 보고서에도 바로 반영
  // 반입 기록 삭제 → 병원재고 -200, 잔량 +200 (반입 전으로)
  await call(e, `/tx/${inTx.id}`, 'DELETE');
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [800, it.hospital_stock]);
});

test('out reduces only hospital stock, deleting it restores; daily close replaces the same day usage', async () => {
  const e = env(); await call(e, '/state');
  await call(e, '/adjust', 'POST', { item_id: item(e, '카프리가스').id, hospital_stock: 10, date: '2026-11-08' });
  await call(e, '/adjust', 'POST', { item_id: item(e, '더마 하이드로 팩').id, hospital_stock: 10, date: '2026-11-08' });
  const it = item(e, '카프리가스');
  await call(e, '/out', 'POST', { item_id: it.id, qty: 2, date: '2026-11-09' });
  assert.deepEqual([item(e, '카프리가스').hospital_stock, item(e, '카프리가스').vendor_stock], [it.hospital_stock - 2, 0]);
  const out = e.inv.prepare(`SELECT id, amount FROM inv_tx WHERE kind = 'out' ORDER BY id DESC`).get();
  assert.equal(out.amount, null);
  await call(e, `/tx/${out.id}`, 'DELETE');
  assert.equal(item(e, '카프리가스').hospital_stock, it.hospital_stock);
  const pack = item(e, '더마 하이드로 팩');
  // 일일재고는 팀장 출근일에만(2026-11-08 규칙)
  e.inv.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance, start_time, end_time) VALUES (1, '2026-11-09', '정상근무', '10:00', '19:30')`).run();
  await call(e, '/daily', 'POST', { date: '2026-11-09', patients: 15, used: { [pack.id]: 3 } });
  await call(e, '/daily', 'POST', { date: '2026-11-09', patients: 16, used: { [pack.id]: 1 } }); // 고쳐 저장
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, pack.hospital_stock - 1);
  const d = await call(e, '/daily?date=2026-11-09');
  assert.equal(d.data.day.patients, 16);
  assert.equal(d.data.items.find(i => i.id === pack.id).used, 1);
});

test('prepaid items only move through prepaid payment and prepaid 반입 (never a plain receive, not even 0 won)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 모델링팩');
  for (const amount of [undefined, 0, 1000]) assert.equal((await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 5, amount, date: '2026-11-06' })).status, 400);
  assert.equal(item(e, '보관용 모델링팩').hospital_stock, it.hospital_stock);
});

test('prepaid order rule (user spec 2026-11-09): use keep first, new prepaid only for the shortage, deduct only at 입고확정', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  const o500 = e.inv.prepare('SELECT id FROM inv_options WHERE item_id = ? AND prepaid = 1 AND qty = 500').get(it.id).id;
  const o300 = e.inv.prepare('SELECT id, amount FROM inv_options WHERE item_id = ? AND prepaid = 1 AND qty = 300').get(it.id);
  const h0 = it.hospital_stock;
  await call(e, '/adjust', 'POST', { item_id: it.id, vendor_stock: 50, date: '2026-11-01' });
  // 킵 50 · 주문 100 → 옵션 없이는 막힘
  assert.equal((await call(e, '/prepaid-order', 'POST', { item_id: it.id, qty: 100, date: '2026-11-09' })).status, 400);
  // 500 선택 → 주문 후 킵잔량 450, 결제 500,000
  const r = await call(e, '/prepaid-order', 'POST', { item_id: it.id, qty: 100, option_id: o500, date: '2026-11-09' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.keep, r.data.after, r.data.pay], [50, 450, 500000]);
  // 주문 때는 차감 없음: 잔량 = 50 + 500(신규 결제분), 병원재고 그대로
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [550, h0]);
  const pend = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id && o.prepaid);
  assert.equal(pend.qty, 100);
  // 입고확정(실제 100) 때만 킵잔량 − 100, 병원재고 + 100
  assert.equal((await call(e, '/receive', 'POST', { order_id: pend.id, actual_qty: 100, date: '2026-11-10' })).status, 200);
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [450, h0 + 100]);
  // 킵 450 · 주문 200 → 신규 선결제 없음(옵션을 주면 막힘), 결제 0원, 주문 후 250
  assert.equal((await call(e, '/prepaid-order', 'POST', { item_id: it.id, qty: 200, option_id: o300.id })).status, 400);
  const r2 = await call(e, '/prepaid-order', 'POST', { item_id: it.id, qty: 200, date: '2026-11-11' });
  assert.deepEqual([r2.data.after, r2.data.pay, r2.data.option], [250, 0, null]);
  assert.equal(item(e, '보관용 3종 시트팩').vendor_stock, 450); // 주문만으로는 안 줄어듦
  // 받기 전 주문(200)은 킵잔량에서 예약된 것으로 봄: 킵 450 − 200 = 250 · 주문 300 → 50 모자람 → 300 옵션 → 주문 후 250
  const r3 = await call(e, '/prepaid-order', 'POST', { item_id: it.id, qty: 300, option_id: o300.id, date: '2026-11-12' });
  assert.deepEqual([r3.data.keep, r3.data.after, r3.data.pay], [250, 250, o300.amount]);
  // 결제는 이달 지출에 한 번씩만(500,000 + 300 옵션)
  assert.equal((await call(e, '/report?month=2026-11')).data.spend_prepaid, 500000 + o300.amount);
});

test('gifts and promotions: bought + bonus quantities, price from bought only unless a promo price is typed', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, 'GA20%'); // 40,000원 / 1개
  const h0 = it.hospital_stock;
  // 10+10: 산 10 + 증정 10 → 20개, 금액은 산 10개만큼
  let r = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 20, bonus_qty: 10, date: '2026-11-09', memo: '10+10' });
  assert.equal(r.data.amount, 400000);
  // 5+2 행사가(직접 입력) → 7개, 금액은 입력한 값
  r = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 7, bonus_qty: 2, amount: 180000, date: '2026-11-09', memo: '5+2 행사' });
  assert.equal(r.data.amount, 180000);
  // 증정만 3개 → 0원
  r = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 3, bonus_qty: 3, date: '2026-11-09', memo: '증정' });
  assert.equal(r.data.amount, 0);
  assert.equal(item(e, 'GA20%').hospital_stock, h0 + 30);
  assert.equal((await call(e, '/report?month=2026-11')).data.spend_general, 580000);
});

test('split arrivals: each arrival keeps its own date, the payment is counted once', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, 'GA20%');
  const opt = e.inv.prepare('SELECT * FROM inv_options WHERE item_id = ? ORDER BY id LIMIT 1').get(it.id);
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 10, date: '2026-11-02' })).status, 200);
  const order = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
  const total = order.qty + order.bonus_qty;
  // 11/3 에 6개 → 주문은 남아 있고 받음 6
  assert.equal((await call(e, '/receive', 'POST', { order_id: order.id, actual_qty: 6, date: '2026-11-03' })).status, 200);
  const mid = (await call(e, '/state')).data.orders.find(o => o.id === order.id);
  assert.equal(mid.received_qty, 6);
  // 11/5 에 나머지 → 주문 끝
  assert.equal((await call(e, '/receive', 'POST', { order_id: order.id, actual_qty: total - 6, date: '2026-11-05' })).status, 200);
  assert.equal((await call(e, '/state')).data.orders.filter(o => o.id === order.id).length, 0);
  const txs = e.inv.prepare(`SELECT date, qty, amount FROM inv_tx WHERE order_id = ? AND kind = 'in' ORDER BY id`).all(order.id).map(r => ({ ...r }));
  assert.deepEqual(txs.map(t => t.date), ['2026-11-03', '2026-11-05']);
  assert.deepEqual(txs.map(t => t.amount), [order.amount, 0]); // 결제금액은 한 번만
  assert.equal(item(e, 'GA20%').hospital_stock, it.hospital_stock + total);
  const rep = (await call(e, '/report?month=2026-11')).data;
  assert.equal(rep.spend_general, order.amount);
  // 금액이 걸린 첫 기록은 뒤 도착분보다 먼저 못 지움
  const [firstTx, secondTx] = e.inv.prepare(`SELECT id FROM inv_tx WHERE order_id = ? AND kind = 'in' ORDER BY id`).all(order.id);
  assert.equal((await call(e, `/tx/${firstTx.id}`, 'DELETE')).status, 409);
  assert.equal((await call(e, `/tx/${secondTx.id}`, 'DELETE')).status, 200);
  // 남은 것이 안 오면 '마감'(취소 대신 받은 만큼으로 끝)
  assert.equal((await call(e, `/orders/${order.id}/cancel`, 'POST')).status, 200);
  assert.equal(e.inv.prepare('SELECT status FROM inv_orders WHERE id = ?').get(order.id).status, 'closed');
  // 마감한 주문은 도착 기록을 지워도 다시 열리지 않음
  await call(e, `/tx/${firstTx.id}`, 'DELETE');
  assert.equal(e.inv.prepare('SELECT status FROM inv_orders WHERE id = ?').get(order.id).status, 'closed');
});

test('invoice photos: one photo on several same-day rows; 0-won rows are not counted as missing', async () => {
  const e = env(); const objects = new Map();
  e.BUCKET = { async put(k, v) { objects.set(k, v); }, async get(k) { return objects.has(k) ? { body: objects.get(k) } : null; }, async delete(k) { objects.delete(k); } };
  await call(e, '/state');
  const a = item(e, 'GA20%'), b = item(e, 'GA30%');
  const ra = await call(e, '/receive', 'POST', { item_id: a.id, actual_qty: 1, amount: 40000, date: '2026-11-04', invoice: true });
  assert.ok(ra.data.tx_id > 0);
  // 받음 체크만으로는 '명세서 받음'이 안 됨(사진을 올려야만)
  assert.equal(e.inv.prepare('SELECT invoice FROM inv_tx WHERE id = ?').get(ra.data.tx_id).invoice, 0);
  assert.equal((await call(e, `/tx/${ra.data.tx_id}`, 'PATCH', { invoice: true })).status, 200);
  assert.equal(e.inv.prepare('SELECT invoice FROM inv_tx WHERE id = ?').get(ra.data.tx_id).invoice, 0);
  await call(e, '/receive', 'POST', { item_id: b.id, actual_qty: 1, amount: 0, date: '2026-11-04', memo: '교환' });
  const [ta, tb] = e.inv.prepare(`SELECT id FROM inv_tx WHERE kind = 'in' ORDER BY id`).all();
  // 돈이 나간 기록 1건만 미등록(0원 교환은 안 셈)
  assert.equal((await call(e, '/report?month=2026-11')).data.no_invoice, 1);
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const fd = new FormData(); fd.append('file', new File([jpg], 'inv.jpg', { type: 'image/jpeg' })); fd.append('tx_ids', `${ta.id},${tb.id}`);
  const up = await handleApi(new Request('https://site.test/api/inventory/invoices', { method: 'POST', headers: authH(), body: fd }), e);
  assert.equal(up.status, 200, await up.clone().text());
  const { id } = await up.json();
  const rows = (await call(e, '/tx?from=2026-11-01&to=2026-11-30')).data.rows;
  assert.deepEqual(rows.filter(r => r.invoice_ids).map(r => r.invoice_ids).sort(), [String(id), String(id)]);
  assert.equal((await call(e, '/report?month=2026-11')).data.no_invoice, 0);
  assert.equal(e.inv.prepare('SELECT invoice FROM inv_tx WHERE id = ?').get(ta.id).invoice, 1); // 사진이 올라가서 받음
  const file = await handleApi(new Request(`https://site.test/api/inventory/invoices/${id}/file`, { headers: authH() }), e);
  assert.equal(file.status, 200); assert.equal(file.headers.get('content-type'), 'image/jpeg');
  // 사진이 아닌 파일은 막음
  const bad = new FormData(); bad.append('file', new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], 'x.txt')); bad.append('tx_ids', String(ta.id));
  assert.equal((await handleApi(new Request('https://site.test/api/inventory/invoices', { method: 'POST', headers: authH(), body: bad }), e)).status, 400);
  // 사진 지우기 → 파일도 지움, 다시 미등록 1
  await call(e, `/invoices/${id}`, 'DELETE');
  assert.equal(objects.size, 0);
  assert.equal(e.inv.prepare('SELECT invoice FROM inv_tx WHERE id = ?').get(ta.id).invoice, 0); // 사진을 지우면 받음도 풀림
  assert.equal((await call(e, '/report?month=2026-11')).data.no_invoice, 1);
});

test('prepaid order with a hospital delivery amount: stays in keep stock until the arrival is confirmed', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  const opt = e.inv.prepare(`SELECT id FROM inv_options WHERE item_id = ? AND qty = 500`).get(it.id);
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 1, date: '2026-11-09', ship_qty: 9999 })).status, 400);
  const r = await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 1, date: '2026-11-09', ship_qty: 200 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // 주문 직후: 업체재고에 전부, 병원재고는 그대로, 반입 예정 200 한 줄
  const v0 = it.vendor_stock;
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [v0 + 500, it.hospital_stock]);
  const pend = (await call(e, '/state')).data.orders.filter(o => o.item_id === it.id);
  assert.deepEqual(pend.map(o => [o.prepaid, o.qty, o.option_label]), [[1, 200, '입고 예정']]);
  // 같은 물건을 선결제 반입으로 또 받는 건 막음
  assert.equal((await call(e, '/receive', 'POST', { from_prepaid: true, item_id: it.id, actual_qty: 10 })).status, 409);
  // 실제 180 도착 → 업체 −180, 병원 +180, 예정은 끝, 금액 없음
  assert.equal((await call(e, '/receive', 'POST', { order_id: pend[0].id, actual_qty: 180, date: '2026-11-10' })).status, 200);
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [v0 + 320, it.hospital_stock + 180]);
  assert.equal((await call(e, '/state')).data.orders.filter(o => o.item_id === it.id).length, 0);
  const inTx = e.inv.prepare(`SELECT * FROM inv_tx WHERE kind = 'prepaid_in' ORDER BY id DESC`).get();
  assert.equal(inTx.amount, 0);
  // 입고확정 기록을 지우면 되돌리고 예정도 다시 받기 전으로
  await call(e, `/tx/${inTx.id}`, 'DELETE');
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [v0 + 500, it.hospital_stock]);
  assert.equal((await call(e, '/state')).data.orders.filter(o => o.item_id === it.id).length, 1);
  // 선결제 결제 기록을 지우면 받기 전 반입 예정도 함께 취소
  const buy = e.inv.prepare(`SELECT id FROM inv_tx WHERE kind = 'prepaid_buy' ORDER BY id DESC`).get();
  await call(e, `/tx/${buy.id}`, 'DELETE');
  assert.equal((await call(e, '/state')).data.orders.filter(o => o.item_id === it.id).length, 0);
  assert.equal(item(e, '보관용 3종 시트팩').vendor_stock, v0);
});

test('daily close is computed by the chosen date, not by when it was typed in', async () => {
  const e = env(); await call(e, '/state');
  const pack = item(e, '더마 하이드로 팩');
  await call(e, '/adjust', 'POST', { item_id: pack.id, hospital_stock: 6, date: '2026-11-08' });
  // 11/9 마감을 못 적은 채로 11/10에 300 입고(재고 맞추기로 대신) → 지금 재고 306
  await call(e, '/adjust', 'POST', { item_id: pack.id, hospital_stock: 306, date: '2026-11-10' });
  // 나중에 11/9 마감을 연다: 마감 전 재고는 그날 기준 6
  const d = await call(e, '/daily?date=2026-11-09');
  assert.equal(d.data.items.find(i => i.id === pack.id).stock_at, 6);
  // 11/9 마감재고 4 → 그날 사용 2, 11/10 입고 300은 그대로
  const r = await call(e, '/daily', 'POST', { date: '2026-11-09', closing: { [pack.id]: 4 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(e.inv.prepare(`SELECT qty FROM inv_tx WHERE kind = 'out' AND daily_date = '2026-11-09' AND deleted_at IS NULL`).get().qty, 2);
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 304);
  // 같은 날 다시 고쳐 저장(마감재고 5) → 사용 1로 바뀜, 재고 305
  await call(e, '/daily', 'POST', { date: '2026-11-09', closing: { [pack.id]: 5 } });
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 305);
  assert.equal((await call(e, '/daily?date=2026-11-09')).data.items.find(i => i.id === pack.id).stock_at, 5);
  // 그날 장부보다 많이 세면 센 수량이 그날 재고가 됨(11/10 입고 300은 그대로 더해짐)
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-09', closing: { [pack.id]: 50 } })).status, 200);
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 350);
});

test('inventory needs login', async () => {
  const e = env();
  const r = await handleApi(new Request('https://site.test/api/inventory/state'), e);
  assert.equal(r.status, 401);
});

test('more old attendance numbers fill only empty cells and add missing days', async () => {
  const e = env(); await call(e, '/state');
  const sq = e.inv;
  sq.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance, start_time, end_time, managed_count, designated_count) VALUES (1, '2026-06-01', '정상근무', '10:00', '19:30', NULL, 2)`).run();
  const r = await call(e, '/import-merge', 'POST', { rows: [
    { id: 99, staff_id: 1, work_date: '2026-06-01', attendance: '정상근무', managed_count: 3, designated_count: 5 },
    { id: 98, staff_id: 2, work_date: '2026-06-02', attendance: '정상근무', start_time: '10:00', end_time: '19:30', work_minutes: 570, managed_count: 4 },
    { staff_id: 3, work_date: '2026-06-02', attendance: '연차' },
  ] });
  assert.deepEqual([r.data.added, r.data.filled, r.data.skipped], [1, 1, 1]);
  const a = sq.prepare(`SELECT managed_count, designated_count FROM staff_attendance WHERE staff_id = 1 AND work_date = '2026-06-01'`).get();
  assert.deepEqual([a.managed_count, a.designated_count], [3, 2]); // 비어 있던 관리 인원만 채움, 지정 2는 그대로
  assert.equal(sq.prepare(`SELECT managed_count FROM staff_attendance WHERE staff_id = 2 AND work_date = '2026-06-02'`).get().managed_count, 4);
  const again = await call(e, '/import-merge', 'POST', { rows: [{ staff_id: 2, work_date: '2026-06-02', attendance: '정상근무', managed_count: 9 }] });
  assert.deepEqual([again.data.added, again.data.filled], [0, 0]); // 두 번 넣어도 그대로
});

test('3종 시트팩 선결제 300장 is 450,000 (also fixed on an existing database)', async () => {
  const e = env(); await call(e, '/state');
  const opt = () => e.inv.prepare(`SELECT amount FROM inv_options WHERE item_id = 1010 AND qty = 300`).get().amount;
  assert.equal(opt(), 450000);
  e.inv.prepare(`UPDATE inv_options SET amount = 360000 WHERE item_id = 1010 AND qty = 300`).run();
  e.inv.prepare(`DELETE FROM inv_meta WHERE key = 'fixes'`).run();
  const { resetInvSchemaCache } = await import('../worker/invSchema.js'); resetInvSchemaCache();
  await call(e, '/state');
  assert.equal(opt(), 450000);
});

test('general items use the registered unit price; prepaid purchase and receipt are separate records', async () => {
  const e = env(); await call(e, '/state');
  const gel = item(e, '클렌징 젤 300ml'), iono = item(e, '이온토P'), pack = item(e, '보관용 3종 시트팩');
  // 금액을 안 넣으면 구매단가 × 수량(증정은 금액 제외, 재고는 포함)
  const r1 = await call(e, '/receive', 'POST', { item_id: gel.id, actual_qty: 6, bonus_qty: 1, date: '2026-11-09' });
  assert.equal(r1.data.amount, 5 * 29000);
  assert.equal(item(e, '클렌징 젤 300ml').hospital_stock, gel.hospital_stock + 6);
  assert.equal(item(e, '클렌징 젤 300ml').vendor_stock, 0);
  // 주문단위(box 50) ≠ 재고단위(ea): 구성수량으로 환산
  assert.equal((await call(e, '/receive', 'POST', { item_id: iono.id, actual_qty: 50, date: '2026-11-09' })).data.amount, 350000);
  // 단가 미확인은 금액 없음(0원으로 만들지 않음)
  const powder = e.inv.prepare('SELECT * FROM inv_items WHERE id = 3001').get();
  assert.equal((await call(e, '/receive', 'POST', { item_id: powder.id, actual_qty: 3, date: '2026-11-09' })).data.amount, null);
  // 선결제 품목은 일반 입고로 받지 않음
  assert.equal((await call(e, '/receive', 'POST', { item_id: pack.id, actual_qty: 10 })).status, 400);
  // 선결제 구매: 금액 1회, 구매+증정 수량이 잔량, 개당원가 = 금액 ÷ 증정 포함 수량
  const optId = (await call(e, '/options', 'POST', { item_id: pack.id, label: '500+50', qty: 500, bonus_qty: 50, amount: 550000, prepaid: true })).data.items.find(i => i.id === pack.id).options.find(o => o.label === '500+50').id;
  await call(e, '/orders', 'POST', { item_id: pack.id, option_id: optId, count: 1, date: '2026-11-09' });
  let st = (await call(e, '/state')).data.items.find(i => i.id === pack.id);
  assert.deepEqual([st.vendor_stock, st.hospital_stock, st.unit_cost], [550, pack.hospital_stock, 1000]);
  // 반입은 재고 이동만: 금액·지출 그대로
  const before = (await call(e, '/report?month=2026-11')).data;
  await call(e, '/receive', 'POST', { from_prepaid: true, item_id: pack.id, actual_qty: 200, date: '2026-11-10' });
  const after = (await call(e, '/report?month=2026-11')).data;
  assert.equal(after.spend_total, before.spend_total);
  st = (await call(e, '/state')).data.items.find(i => i.id === pack.id);
  assert.deepEqual([st.vendor_stock, st.hospital_stock, st.unit_cost], [350, pack.hospital_stock + 200, 1000]);
  // 출고는 병원재고만
  await call(e, '/out', 'POST', { item_id: pack.id, qty: 5, date: '2026-11-10' });
  st = (await call(e, '/state')).data.items.find(i => i.id === pack.id);
  assert.deepEqual([st.vendor_stock, st.hospital_stock], [350, pack.hospital_stock + 195]);
  assert.equal((await call(e, '/report?month=2026-11')).data.spend_total, before.spend_total);
});

test('an item saved with a price but no purchase condition gets one so it can be ordered', async () => {
  const e = env(); await call(e, '/state');
  const r = await call(e, '/items', 'POST', { name: '테스트 크림', stock_unit: 'ea', order_unit: 'box', pack_qty: 10, price: 50000 });
  const it = r.data.items.find(i => i.name === '테스트 크림');
  assert.deepEqual(it.options.map(o => [o.qty, o.amount]), [[10, 50000]]);
});

// 2026-11-09 사용자 문서(재고관리 최종 수정 1~23)
async function callId(e, path, method, body, id) {
  const h = authH(); h.set('Content-Type', 'application/json'); h.set('x-req-id', id);
  const r = await handleApi(new Request(`https://site.test/api/inventory${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), e);
  return { status: r.status, data: await r.json() };
}
test('spec example: prepaid 500 → 100 in → same request again → 30 out → same again → cancel out', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  const o500 = e.inv.prepare('SELECT id, amount FROM inv_options WHERE item_id = ? AND prepaid = 1 AND qty = 500').get(it.id);
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 0, date: '2026-11-01' });
  const st = () => { const x = item(e, '보관용 3종 시트팩'); return [x.hospital_stock, x.vendor_stock]; };
  const r = await call(e, '/prepaid-order', 'POST', { item_id: it.id, qty: 100, option_id: o500.id, date: '2026-11-02' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(st(), [0, 500]);
  const pend = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id && o.prepaid);
  const a = await callId(e, '/receive', 'POST', { order_id: pend.id, actual_qty: 100, date: '2026-11-03' }, 'req-in-0001');
  const b = await callId(e, '/receive', 'POST', { order_id: pend.id, actual_qty: 100, date: '2026-11-03' }, 'req-in-0001');
  assert.equal(b.data.duplicate, true); assert.equal(b.data.tx_id, a.data.tx_id);
  assert.deepEqual(st(), [100, 400]);
  await callId(e, '/out', 'POST', { item_id: it.id, qty: 30, date: '2026-11-04' }, 'req-out-0001');
  await callId(e, '/out', 'POST', { item_id: it.id, qty: 30, date: '2026-11-04' }, 'req-out-0001');
  assert.deepEqual(st(), [70, 400]);
  const out = e.inv.prepare(`SELECT id FROM inv_tx WHERE kind = 'out' AND item_id = ? AND deleted_at IS NULL`).all(it.id);
  assert.equal(out.length, 1);
  await call(e, `/tx/${out[0].id}`, 'DELETE');
  assert.deepEqual(st(), [100, 400]);
  // 결제는 처음 한 번만, 반입·출고는 0원
  assert.equal((await call(e, '/report?month=2026-11')).data.spend_prepaid, o500.amount);
});

test('stock never goes below zero: out, deleting a paid prepaid record already brought in, and the database itself', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '카프리가스');
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 3, date: '2026-11-01' });
  assert.equal((await call(e, '/out', 'POST', { item_id: it.id, qty: 4, date: '2026-11-02' })).status, 400);
  assert.equal(item(e, '카프리가스').hospital_stock, 3);
  const pp = item(e, '보관용 3종 시트팩');
  const o300 = e.inv.prepare('SELECT id FROM inv_options WHERE item_id = ? AND prepaid = 1 AND qty = 300').get(pp.id);
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: 300, option_id: o300.id, date: '2026-11-06' });
  const pend = (await call(e, '/state')).data.orders.find(o => o.item_id === pp.id && o.prepaid);
  await call(e, '/receive', 'POST', { order_id: pend.id, actual_qty: 300, date: '2026-11-06' });
  const buy = e.inv.prepare(`SELECT id FROM inv_tx WHERE kind = 'prepaid_buy' AND item_id = ?`).get(pp.id);
  const del = await call(e, `/tx/${buy.id}`, 'DELETE');
  assert.equal(del.status, 409); // 그대로 두면 선결제 잔량 −300이 됨
  assert.equal(item(e, '보관용 3종 시트팩').vendor_stock, 0);
  assert.throws(() => e.inv.prepare('UPDATE inv_items SET hospital_stock = -1 WHERE id = ?').run(it.id), /INV_NEGATIVE/);
  // 이미 마이너스인 예전 값은 더 줄어들 때만 막음(다른 칸은 고칠 수 있음)
  e.inv.exec('DROP TRIGGER inv_items_no_negative'); e.inv.prepare('UPDATE inv_items SET vendor_stock = -300 WHERE id = ?').run(pp.id);
  e.inv.exec(`CREATE TRIGGER inv_items_no_negative BEFORE UPDATE OF hospital_stock, vendor_stock ON inv_items WHEN (NEW.hospital_stock < -0.0005 AND NEW.hospital_stock < OLD.hospital_stock) OR (NEW.vendor_stock < -0.0005 AND NEW.vendor_stock < OLD.vendor_stock) BEGIN SELECT RAISE(ABORT, 'INV_NEGATIVE'); END`);
  assert.equal((await call(e, '/out', 'POST', { item_id: pp.id, qty: 1, date: '2026-11-07' })).status, 200);
});

test('editing a quantity applies only the difference, the payment stays', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, 'GA20%');
  const r = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 5, date: '2026-11-03' });
  const h = item(e, 'GA20%').hospital_stock;
  const amount = e.inv.prepare('SELECT amount FROM inv_tx WHERE id = ?').get(r.data.tx_id).amount;
  assert.equal((await call(e, `/tx/${r.data.tx_id}`, 'PATCH', { actual_qty: 3 })).status, 200);
  assert.equal(item(e, 'GA20%').hospital_stock, h - 2);
  const t = e.inv.prepare('SELECT qty, hospital_delta, amount FROM inv_tx WHERE id = ?').get(r.data.tx_id);
  assert.deepEqual([t.qty, t.hospital_delta, t.amount], [3, 3, amount]);
  await call(e, '/out', 'POST', { item_id: it.id, qty: 1, date: '2026-11-04' });
  const out = e.inv.prepare(`SELECT id FROM inv_tx WHERE kind = 'out' ORDER BY id DESC`).get();
  await call(e, `/tx/${out.id}`, 'PATCH', { actual_qty: 2 });
  assert.equal(item(e, 'GA20%').hospital_stock, h - 4);
  assert.equal((await call(e, `/tx/${out.id}`, 'PATCH', { actual_qty: 99 })).status, 400);
});

test('daily record: 작성제외 on leader days off, 미작성 on work days, every save is kept with who and when', async () => {
  const e = env(); await call(e, '/state');
  e.inv.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance) VALUES (1, '2026-11-03', '연차')`).run();
  e.inv.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance, start_time, end_time) VALUES (1, '2026-11-04', '정상근무', '10:00', '19:30')`).run();
  assert.equal((await call(e, '/daily?date=2026-11-03')).data.record.state, 'skip');
  assert.equal((await call(e, '/daily?date=2026-11-04')).data.record.state, 'missing');
  assert.equal((await call(e, '/daily?date=2026-11-08')).data.record.state, 'skip'); // 일요일
  await call(e, '/daily', 'POST', { date: '2026-11-04', patients: 10, used: {} });
  await call(e, '/daily', 'POST', { date: '2026-11-04', patients: 12, used: {} });
  const d = (await call(e, '/daily?date=2026-11-04')).data.record;
  assert.equal(d.state, 'done');
  assert.deepEqual(d.log.map(l => l.patients), [10, 12]);
  assert.ok(d.first_at && d.first_by);
});

// 2026-11-09 사용자: 휴무·연차·상담 날은 건너뛰고 다음 근무일에 센 마감재고가 병원재고가 된다(검증 기준 0~9)
test('daily count after skipped days: the counted number becomes hospital stock, once, without touching vendor stock', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '일회용해면');
  const pp = item(e, '보관용 3종 시트팩');
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 100, date: '2026-11-02' });
  await call(e, '/adjust', 'POST', { item_id: pp.id, hospital_stock: 50, vendor_stock: 200, date: '2026-11-02' });
  for (const [d, st] of [['2026-11-03', '미기록'], ['2026-11-04', '휴무'], ['2026-11-05', '연차'], ['2026-11-06', '상담']])
    e.inv.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance) VALUES (1, ?, ?)`).run(d, st);
  e.inv.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance, start_time, end_time) VALUES (1, '2026-11-07', '정상근무', '10:00', '19:30')`).run();
  // 0~3: 미기록·휴무·연차·상담 날 미작성 → 변동 없음
  for (const d of ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06']) await call(e, `/daily?date=${d}`);
  assert.equal(item(e, '일회용해면').hospital_stock, 100);
  // 그 사이 입고 10은 그대로(9)
  await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 10, date: '2026-11-05' });
  assert.equal(item(e, '일회용해면').hospital_stock, 110);
  // 4: 다음 근무일 마감재고 80 → 병원재고 80(차이 30만 한 번)
  const r = await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [it.id]: 80 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(item(e, '일회용해면').hospital_stock, 80);
  // 5: 같은 기록 재저장 → 그대로 80
  await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [it.id]: 80 } });
  assert.equal(item(e, '일회용해면').hospital_stock, 80);
  // 6: 마감재고 수정 75 → 75, 장부보다 많은 120으로 수정 → 120
  await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [it.id]: 75 } });
  assert.equal(item(e, '일회용해면').hospital_stock, 75);
  await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [it.id]: 120 } });
  assert.equal(item(e, '일회용해면').hospital_stock, 120);
  // 비운 칸(이번에 안 셈)은 손대지 않음
  await call(e, '/daily', 'POST', { date: '2026-11-07', patients: 9, used: {}, closing: {} });
  assert.equal(item(e, '일회용해면').hospital_stock, 120);
  // 9: 입고 기록은 한 번만, 일일재고 기록은 그날 한 줄만
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_tx WHERE item_id = ? AND kind = 'in' AND deleted_at IS NULL`).get(it.id).n, 1);
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_tx WHERE item_id = ? AND daily_date = '2026-11-07' AND deleted_at IS NULL`).get(it.id).n, 1);
  // 8: 일일재고 입력은 업체재고(선결제 잔량)를 바꾸지 않음
  await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [pp.id]: 30 } });
  assert.deepEqual([item(e, '보관용 3종 시트팩').hospital_stock, item(e, '보관용 3종 시트팩').vendor_stock], [30, 200]);
  // 7: 선결제 반입 → 업체재고 −, 병원재고 +
  await call(e, '/receive', 'POST', { item_id: pp.id, from_prepaid: true, actual_qty: 100, date: '2026-11-08' });
  assert.deepEqual([item(e, '보관용 3종 시트팩').hospital_stock, item(e, '보관용 3종 시트팩').vendor_stock], [130, 100]);
  // 날짜 기준: 11/7 마감을 다시 저장해도 11/8 반입은 그대로
  await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [pp.id]: 30 } });
  assert.deepEqual([item(e, '보관용 3종 시트팩').hospital_stock, item(e, '보관용 3종 시트팩').vendor_stock], [130, 100]);
});

test('one-time fix: a negative prepaid balance from a deleted purchase is restored, otherwise set to 0', async () => {
  const e = env(); await call(e, '/state');
  const pp = item(e, '보관용 3종 시트팩');
  const o300 = e.inv.prepare('SELECT id, amount FROM inv_options WHERE item_id = ? AND prepaid = 1 AND qty = 300').get(pp.id);
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: 300, option_id: o300.id, date: '2026-11-06' });
  const pend = (await call(e, '/state')).data.orders.find(o => o.item_id === pp.id && o.prepaid);
  await call(e, '/receive', 'POST', { order_id: pend.id, actual_qty: 300, date: '2026-11-09' });
  // 실제 사이트처럼 결제 기록이 지워져 −300이 된 상태를 만든다(지금은 화면으로는 못 지움)
  const buy = e.inv.prepare(`SELECT id FROM inv_tx WHERE kind = 'prepaid_buy' AND item_id = ?`).get(pp.id);
  e.inv.exec('DROP TRIGGER inv_items_no_negative');
  e.inv.prepare('UPDATE inv_tx SET deleted_at = 1, deleted_by = ? WHERE id = ?').run('u1', buy.id);
  e.inv.prepare('UPDATE inv_items SET vendor_stock = -300 WHERE id = ?').run(pp.id);
  const ga = item(e, 'GA20%'); e.inv.prepare('UPDATE inv_items SET vendor_stock = -5 WHERE id = ?').run(ga.id);
  e.inv.prepare(`UPDATE inv_meta SET value = replace(value, 'negfix1', '') WHERE key = 'fixes'`).run();
  const e2 = { ...e, INV_DB: d1(e.inv) }; // 다음 접속(새 연결)
  const h = item(e, '보관용 3종 시트팩').hospital_stock;
  await call(e2, '/state');
  assert.deepEqual([item(e, '보관용 3종 시트팩').vendor_stock, item(e, '보관용 3종 시트팩').hospital_stock], [0, h]);
  assert.equal(e.inv.prepare('SELECT deleted_at FROM inv_tx WHERE id = ?').get(buy.id).deleted_at, null); // 결제 기록 되살림
  assert.equal((await call(e2, '/report?month=2026-11')).data.spend_prepaid, o300.amount);
  assert.equal(item(e, 'GA20%').vendor_stock, 0); // 메울 기록이 없으면 0으로 맞춤
  // 한 번만
  e.inv.prepare('UPDATE inv_items SET vendor_stock = -1 WHERE id = ?').run(ga.id);
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  assert.equal(item(e, 'GA20%').vendor_stock, -1);
});


// 2026-11-09 점검에서 찾은 것
test('check: over-receiving an order is blocked (general, prepaid, and by editing)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, 'GA20%');
  const opt = e.inv.prepare('SELECT id FROM inv_options WHERE item_id = ? AND prepaid = 0').get(it.id);
  await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 3, date: '2026-11-03' });
  const o = (await call(e, '/state')).data.orders[0];
  assert.equal((await call(e, '/receive', 'POST', { order_id: o.id, actual_qty: 30, date: '2026-11-04' })).status, 400);
  const r = await call(e, '/receive', 'POST', { order_id: o.id, actual_qty: 1, date: '2026-11-04' });
  assert.equal((await call(e, `/tx/${r.data.tx_id}`, 'PATCH', { actual_qty: 4 })).status, 400);
  assert.equal((await call(e, `/tx/${r.data.tx_id}`, 'PATCH', { actual_qty: 3 })).status, 200);
  const pp = item(e, '보관용 3종 시트팩');
  await call(e, '/adjust', 'POST', { item_id: pp.id, vendor_stock: 100, date: '2026-11-01' });
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: 40, date: '2026-11-05' });
  const po = (await call(e, '/state')).data.orders.find(x => x.prepaid);
  assert.equal((await call(e, '/receive', 'POST', { order_id: po.id, actual_qty: 41, date: '2026-11-06' })).status, 400);
});

test('check: replaying a long saved response does not crash', async () => {
  const e = env(); await call(e, '/state');
  const body = { name: '점검 품목', stock_unit: 'ea', price: 1000, min_stock: 1 };
  const a = await callId(e, '/items', 'POST', body, 'req-item-0001');
  const b = await callId(e, '/items', 'POST', body, 'req-item-0001');
  assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(b.data.duplicate, true);
  assert.equal(e.inv.prepare(`SELECT count(*) n FROM inv_items WHERE name = '점검 품목'`).get().n, 1);
});

test('check: a failing schema read never rebuilds (wipes) the inventory tables', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, 'GA20%');
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 40, date: '2026-11-01' });
  const base = d1(e.inv);
  const flaky = { ...base, prepare(sql) { if (/key = 'schema'/.test(sql)) throw new Error('D1_ERROR: network'); return base.prepare(sql); } };
  const r = await call({ ...e, INV_DB: flaky }, '/state');
  assert.notEqual(r.status, 200);
  assert.equal(item(e, 'GA20%').hospital_stock, 40);
  assert.ok(e.inv.prepare('SELECT count(*) n FROM inv_tx').get().n > 0);
});

test('check: filling in an earlier daily count keeps a later count true', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '일회용해면');
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 10, date: '2026-11-01' });
  await call(e, '/daily', 'POST', { date: '2026-11-10', closing: { [it.id]: 6 } });
  assert.equal(item(e, '일회용해면').hospital_stock, 6);
  await call(e, '/daily', 'POST', { date: '2026-11-08', closing: { [it.id]: 7 } });
  const at = d => call(e, `/daily?date=${d}`).then(r => r.data.items.find(x => x.id === it.id).stock_at);
  assert.equal(await at('2026-11-08'), 7);
  assert.equal(await at('2026-11-10'), 6);
  assert.equal(item(e, '일회용해면').hospital_stock, 6);
  // 앞 날짜를 장부보다 많게 고쳐도(12) 뒤 날짜 6은 그대로
  await call(e, '/daily', 'POST', { date: '2026-11-08', closing: { [it.id]: 12 } });
  assert.deepEqual([await at('2026-11-08'), await at('2026-11-10'), item(e, '일회용해면').hospital_stock], [12, 6, 6]);
  const s = e.inv.prepare('SELECT coalesce(sum(hospital_delta),0) h FROM inv_tx WHERE item_id = ? AND deleted_at IS NULL').get(it.id).h;
  assert.equal(s, 6);
});

test('check: a prepaid order links its payment and planned delivery in one step', async () => {
  const e = env(); await call(e, '/state');
  const pp = item(e, '보관용 3종 시트팩');
  const o300 = e.inv.prepare('SELECT id FROM inv_options WHERE item_id = ? AND prepaid = 1 AND qty = 300').get(pp.id);
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: 100, option_id: o300.id, date: '2026-11-05' });
  const buy = e.inv.prepare(`SELECT * FROM inv_tx WHERE kind = 'prepaid_buy'`).get();
  const paid = e.inv.prepare(`SELECT id FROM inv_orders WHERE status = 'paid'`).get();
  const pend = e.inv.prepare(`SELECT memo FROM inv_orders WHERE status = 'ordered'`).get();
  assert.equal(buy.order_id, paid.id); assert.equal(pend.memo, `from:${paid.id}`);
});

test('check: replacing a big earlier correction never dips stock below 0 midway, and an exact count still marks the day', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 4, date: '2026-11-01' });
  await call(e, '/out', 'POST', { item_id: it.id, qty: 4, date: '2026-11-05' }); // 지금 0, 11/3 장부 4
  await call(e, '/daily', 'POST', { date: '2026-11-09', closing: { [it.id]: 0 } }); // 장부와 같음 → 0 표시만
  assert.equal(e.inv.prepare(`SELECT count(*) n FROM inv_tx WHERE daily_date = '2026-11-09' AND deleted_at IS NULL`).get().n, 1);
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-03', closing: { [it.id]: 40 } })).status, 200); // +36
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-03', closing: { [it.id]: 2 } })).status, 200); // 큰 + 기록을 바꿔도 막히지 않음
  const at = d => call(e, `/daily?date=${d}`).then(r => r.data.items.find(x => x.id === it.id).stock_at);
  assert.deepEqual([await at('2026-11-03'), await at('2026-11-09'), item(e, '보관용 3종 시트팩').hospital_stock], [2, 0, 0]);
  assert.equal((await call(e, '/tx?from=2026-11-01&to=2026-11-30')).data.rows.some(r => r.daily_date === '2026-11-09'), true); // 11/9 기록이 0이 아니면 보임
});

test('daily: correcting 마감 전 재고 makes the month usage right; hospital stock is still the counted number', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '일회용해면');
  await call(e, '/adjust', 'POST', { item_id: it.id, hospital_stock: 10, date: '2026-11-01' });
  const usage = async () => ((await call(e, '/report?month=2026-11')).data.usage.find(u => u.id === it.id)?.used) ?? 0;
  // 장부 10, 실제 시작 20, 센 마감재고 16 → 병원재고 16. 월 사용량은 2026-12-25부터 '시작 재고 + 입고 − 끝 재고'(재고 기준)라
  // 마감 전 재고를 어떻게 적든 그 달 재고가 0 → 16으로 늘어 −16(입고 기록 없이 늘어난 재고 — 입고 빠짐이 보임)
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-04', closing: { [it.id]: 16 }, opening: { [it.id]: 20 } })).status, 200);
  assert.equal(item(e, '일회용해면').hospital_stock, 16);
  assert.equal(await usage(), -16);
  const g = (await call(e, '/daily?date=2026-11-04')).data.items.find(x => x.id === it.id);
  assert.equal(g.stock_at + g.used + g.open_fix, 20); // 화면에 다시 열면 20
  // 같은 내용 다시 저장 → 그대로
  await call(e, '/daily', 'POST', { date: '2026-11-04', closing: { [it.id]: 16 }, opening: { [it.id]: 20 } });
  assert.deepEqual([item(e, '일회용해면').hospital_stock, await usage()], [16, -16]);
  // 마감 전 재고를 비우고 저장 → 장부 기준(10 → 16), 재고 기준 사용량은 그대로
  await call(e, '/daily', 'POST', { date: '2026-11-04', closing: { [it.id]: 16 } });
  assert.deepEqual([item(e, '일회용해면').hospital_stock, await usage()], [16, -16]);
  // 마감재고가 고친 마감 전 재고보다 많으면 막음
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-04', closing: { [it.id]: 30 }, opening: { [it.id]: 20 } })).status, 400);
  // 뒤 날짜 실사가 있을 때 앞 날짜의 마감 전 재고를 고쳐도 뒤 실사는 그대로
  await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [it.id]: 12 } });
  await call(e, '/daily', 'POST', { date: '2026-11-04', closing: { [it.id]: 15 }, opening: { [it.id]: 25 } });
  const at = d => call(e, `/daily?date=${d}`).then(r => r.data.items.find(x => x.id === it.id).stock_at);
  assert.deepEqual([await at('2026-11-04'), await at('2026-11-07'), item(e, '일회용해면').hospital_stock], [15, 12, 12]);
});

test('check: moving a receipt date before a counted day keeps that count (no double add)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '더마 하이드로 팩');
  assert.equal((await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 6, amount: 1000, date: '2026-11-01' })).status, 200);
  // 11/6 실사: 300장이 이미 들어와 있었는데 입고 기록이 없어 마감재고 290 + 사용 6
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-06', closing: { [it.id]: 290 }, opening: { [it.id]: 296 } })).status, 200);
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 290);
  // 같은 300장을 11/9로 입고확정 → 두 번 더해짐
  const r = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 300, amount: 1000, date: '2026-11-09' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 590);
  const tx = e.inv.prepare(`SELECT id FROM inv_tx WHERE item_id = ? AND kind = 'in' AND date = '2026-11-09'`).get(it.id);
  const p = await call(e, `/tx/${tx.id}`, 'PATCH', { date: '2026-11-06' });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 290);
  const d = (await call(e, '/daily?date=2026-11-06')).data.items.find(x => x.id === it.id);
  assert.equal(d.stock_at, 290);
  assert.equal(Math.round((d.used + d.open_fix) * 1000) / 1000, 6); // 사용량은 적은 그대로
  // 되돌려 옮기면 다시 590
  assert.equal((await call(e, `/tx/${tx.id}`, 'PATCH', { date: '2026-11-09' })).status, 200);
  assert.equal(item(e, '더마 하이드로 팩').hospital_stock, 590);
});

test('check: one-time datefix1 moves the 11/9 prepaid receipt of 3종 시트팩 to 11/6 (590 → 290)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 6 WHERE id = ?').run(it.id);
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-06', closing: { [it.id]: 290 }, opening: { [it.id]: 296 } })).status, 200);
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, memo, created_at) VALUES ('2026-11-09', 'prepaid_in', ?, 300, 300, -300, '입고', 1)`).run(it.id);
  e.inv.prepare('UPDATE inv_items SET hospital_stock = hospital_stock + 300 WHERE id = ?').run(it.id);
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 590);
  const f = e.inv.prepare(`SELECT value FROM inv_meta WHERE key = 'fixes'`).get().value;
  e.inv.prepare(`UPDATE inv_meta SET value = ? WHERE key = 'fixes'`).run(f.replace('datefix1', '').trim());
  const { resetInvSchemaCache } = await import('../worker/invSchema.js'); resetInvSchemaCache();
  await call(e, '/state');
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 290);
  const d = (await call(e, '/daily?date=2026-11-06')).data.items.find(x => x.id === it.id);
  assert.equal(d.stock_at, 290);
  resetInvSchemaCache(); await call(e, '/state'); // 두 번 돌지 않음
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 290);
});

test('check: old app daily counts (dailyfix1) put each photo day exactly as written, once', async () => {
  const e = env({ oldDailyFix: true }); await call(e, '/state');
  e.inv.prepare(`UPDATE inv_items SET daily_mode = CASE WHEN name IN ('보관용 모델링팩','일회용해면') THEN 'count' ELSE 'usage' END WHERE name IN ('보관용 3종 시트팩','더마 하이드로 팩','더마 리바이브 팩','보관용 모델링팩','일회용해면')`).run();
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 400 WHERE name IN ('보관용 3종 시트팩','더마 하이드로 팩','더마 리바이브 팩','보관용 모델링팩','일회용해면')`).run();
  e.inv.prepare(`INSERT OR REPLACE INTO inv_meta (key, value) VALUES ('import', 'old-app-data.json')`).run(); // 예전 자료를 넣은 곳
  for (let k = 0; k < 5; k++) await call(e, '/fix-left');
  const { OLD_DAILY_COUNTS } = await import('../worker/invDailyFix.js');
  for (const day of OLD_DAILY_COUNTS) {
    const d = (await call(e, `/daily?date=${day.d}`)).data;
    for (const [name, [close, used]] of Object.entries(day.i)) {
      const it = d.items?.find(x => x.name === name);
      assert.ok(it, JSON.stringify(d.items?.map(x => x.name)) + JSON.stringify(Object.keys(d)));
      assert.equal(it.stock_at, close, `${day.d} ${name}`);
      if (used) assert.equal(Math.round((it.used + (it.open_fix || 0)) * 1000) / 1000, used, `${day.d} ${name} 사용량`);
    }
  }
  const before = item(e, '보관용 3종 시트팩').hospital_stock;
  await call(e, '/state'); assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, before); // 두 번 안 함
  const d728 = (await call(e, '/daily?date=2026-07-28')).data.items.find(x => x.name === '더마 하이드로 팩');
  assert.equal(d728.stock_at, 13);
  assert.equal((await call(e, '/daily?date=2026-10-02')).data.day.status, '휴무');
  assert.equal((await call(e, '/daily?date=2026-10-27')).data.day.status, '상담');
  assert.equal((await call(e, '/fix-left')).data.left, 0);
});

test('check: dailyfix1 keeps a November count the team lead already wrote', async () => {
  const e = env({ oldDailyFix: true }); await call(e, '/state');
  const id = item(e, '보관용 3종 시트팩').id;
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 400 WHERE id = ?').run(id);
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-06', closing: { [id]: 290 }, opening: { [id]: 296 } })).status, 200);
  e.inv.prepare(`INSERT OR REPLACE INTO inv_meta (key, value) VALUES ('import', 'old-app-data.json')`).run();
  e.inv.prepare(`DELETE FROM inv_meta WHERE key = 'dailyfix1'`).run();
  for (let k = 0; k < 5; k++) await call(e, '/fix-left');
  const d6 = (await call(e, '/daily?date=2026-11-06')).data.items.find(x => x.id === id);
  const d31 = (await call(e, '/daily?date=2026-10-31')).data.items.find(x => x.id === id);
  assert.equal(d31.stock_at, 26);
  assert.equal(d6.stock_at, 290);
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 290);
});

test('check: dailyfix1 finishes with the photo 10/31 and keeps the lead\'s 11/2·11/3 counts', async () => {
  const e = env({ oldDailyFix: true }); await call(e, '/state');
  const id = item(e, '보관용 3종 시트팩').id;
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 25 WHERE id = ?').run(id);
  // 새 앱에서 팀장이 적은 날들(사진 넣기 전)
  await call(e, '/daily', 'POST', { date: '2026-10-31', closing: { [id]: 21 }, opening: { [id]: 25 } });
  await call(e, '/daily', 'POST', { date: '2026-11-02', closing: { [id]: 24 }, opening: { [id]: 26 } });
  await call(e, '/daily', 'POST', { date: '2026-11-03', closing: { [id]: 17 }, opening: { [id]: 23 } });
  e.inv.prepare(`INSERT OR REPLACE INTO inv_meta (key, value) VALUES ('import', 'old-app-data.json')`).run();
  for (let k = 0; k < 5; k++) await call(e, '/fix-left');
  const day = async d => (await call(e, `/daily?date=${d}`)).data.items.find(x => x.id === id);
  const r = d => ({ close: d.stock_at, used: Math.round((d.used + (d.open_fix || 0)) * 1000) / 1000 });
  assert.deepEqual(r(await day('2026-10-31')), { close: 26, used: 4 });
  assert.deepEqual(r(await day('2026-11-02')), { close: 24, used: 2 });
  assert.deepEqual(r(await day('2026-11-03')), { close: 17, used: 6 });
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 17);
  // 점검(2026-11-21): 사진 46일 모두 그 날 끝 병원재고 = 사진 마감재고
  const chk = (await call(e, '/fix-check')).data;
  assert.equal(chk.daily.checked > 200, true);
  assert.deepEqual(chk.daily.wrong, []);
  // 기록 하나가 빠지면(장부 밖에서 10/30 기록만 생김) 그 앞 사진 날짜들이 차이로 보임
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta) VALUES ('2026-10-30', 'out', ?, 1, -1, 0)`).run(id);
  const w = (await call(e, '/fix-check')).data.daily.wrong;
  assert.deepEqual(w.find(x => x.date === '2026-10-29' && x.item === '보관용 3종 시트팩'), { date: '2026-10-29', item: '보관용 3종 시트팩', photo: 31, app: 32 });
  assert.equal(w.some(x => x.date === '2026-10-31'), false);
});

test('user spec 11-10: skipped days change nothing, the next count sets hospital stock exactly once', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '더마 하이드로 팩');
  const stock = () => item(e, '더마 하이드로 팩');
  assert.equal((await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 100, amount: 1000, date: '2026-11-01' })).status, 200);
  const base = stock().hospital_stock, vendor = stock().vendor_stock;
  // 0~3 미기록·휴무·연차·상담 날은 아무것도 안 적음 → 다른 화면을 열어도 그대로
  for (const d of ['2026-11-02', '2026-11-03', '2026-11-04']) await call(e, `/daily?date=${d}`);
  await call(e, '/state'); assert.equal(stock().hospital_stock, base);
  // 4 다음 근무일 실사 80 → 80 (20을 따로 다시 빼지 않음)
  const save = q => call(e, '/daily', 'POST', { date: '2026-11-05', closing: { [it.id]: q } });
  assert.equal((await save(base - 20)).status, 200); assert.equal(stock().hospital_stock, base - 20);
  // 5 같은 기록 다시 저장 → 그대로
  await save(base - 20); assert.equal(stock().hospital_stock, base - 20);
  // 6 마감재고 고침 → 고친 수량 그대로
  await save(base - 25); assert.equal(stock().hospital_stock, base - 25);
  await save(base - 20); assert.equal(stock().hospital_stock, base - 20);
  // 9 사이에 출고가 있어도 그 기록은 그대로, 다음 실사와의 차이만 한 번
  assert.equal((await call(e, '/out', 'POST', { item_id: it.id, qty: 5, date: '2026-11-06' })).status, 200);
  assert.equal(stock().hospital_stock, base - 25);
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-07', closing: { [it.id]: base - 30 } })).status, 200);
  assert.equal(stock().hospital_stock, base - 30);
  const outs = e.inv.prepare(`SELECT count(*) AS n FROM inv_tx WHERE item_id = ? AND kind = 'out' AND daily_date IS NULL AND deleted_at IS NULL`).get(it.id).n;
  assert.equal(outs, 1);
  // 8 일일재고는 업체재고를 바꾸지 않음
  assert.equal(stock().vendor_stock, vendor);
});

test('check: back-dated 입고·출고 add/edit/delete keep a later count and the lead\'s usage (no double, no loss)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '더마 하이드로 팩'), st = () => item(e, '더마 하이드로 팩').hospital_stock;
  await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 50, amount: 1000, date: '2026-11-01' });
  // 11/6 실사: 사용 3, 마감재고 40(재고 차이 −7)
  await call(e, '/daily', 'POST', { date: '2026-11-06', closing: { [it.id]: 40 }, opening: { [it.id]: 43 } });
  assert.equal(st(), 40);
  const day6 = async () => { const d = (await call(e, '/daily?date=2026-11-06')).data.items.find(x => x.id === it.id); return [d.stock_at, Math.round((d.used + (d.open_fix || 0)) * 1000) / 1000]; };
  // 11/5에 받은 10개를 나중에 적음 → 11/6 센 40은 그대로, 사용 3도 그대로(두 번 더해지지 않음)
  const r = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 10, amount: 1000, date: '2026-11-05' });
  assert.equal(st(), 40); assert.deepEqual(await day6(), [40, 3]);
  // 그 입고 수량 10 → 12 수정 → 그대로
  await call(e, `/tx/${r.data.tx_id}`, 'PATCH', { actual_qty: 12 });
  assert.equal(st(), 40); assert.deepEqual(await day6(), [40, 3]);
  // 지움 → 그대로
  await call(e, `/tx/${r.data.tx_id}`, 'DELETE');
  assert.equal(st(), 40); assert.deepEqual(await day6(), [40, 3]);
  // 실사 뒤 날짜의 출고는 그대로 빠짐
  await call(e, '/out', 'POST', { item_id: it.id, qty: 4, date: '2026-11-07' });
  assert.equal(st(), 36); assert.deepEqual(await day6(), [40, 3]);
  // 11/4 출고를 나중에 적음 → 11/6 센 40 그대로, 지금 36 그대로
  await call(e, '/out', 'POST', { item_id: it.id, qty: 2, date: '2026-11-04' });
  assert.equal(st(), 36); assert.deepEqual(await day6(), [40, 3]);
  // 앞날(11/3)을 나중에 셈 → 11/6 사용 3은 그대로
  await call(e, '/daily', 'POST', { date: '2026-11-03', closing: { [it.id]: 45 } });
  assert.equal(st(), 36); assert.deepEqual(await day6(), [40, 3]);
});

test('check: tx list stock column is the stock as of that date, also for records written later', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '더마 하이드로 팩');
  await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 30, amount: 1000, date: '2026-10-01' });
  await call(e, '/daily', 'POST', { date: '2026-10-31', closing: { [it.id]: 26 }, opening: { [it.id]: 30 } });
  await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 300, amount: 1000, date: '2026-11-06' });
  const rows = (await call(e, `/tx?item_id=${it.id}`)).data.rows;
  const oct31 = rows.filter(r => r.date === '2026-10-31');
  assert.equal(Math.min(...oct31.map(r => r.stock_asof)), 26);
  assert.equal(rows.find(r => r.date === '2026-11-06').stock_asof, 326);
});

test('check: datefix2 puts the one November 300-sheet prepaid receipt on 11/6 once (never twice)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '보관용 3종 시트팩');
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 6 WHERE id = ?').run(it.id);
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, memo, created_at) VALUES ('2026-11-09', 'prepaid_in', ?, 300, 300, -300, '입고', 1)`).run(it.id);
  e.inv.prepare('UPDATE inv_items SET hospital_stock = hospital_stock + 300 WHERE id = ?').run(it.id);
  const f = e.inv.prepare(`SELECT value FROM inv_meta WHERE key = 'fixes'`).get().value;
  e.inv.prepare(`UPDATE inv_meta SET value = ? WHERE key = 'fixes'`).run(f.replace('datefix2', '').trim());
  const { resetInvSchemaCache } = await import('../worker/invSchema.js'); resetInvSchemaCache();
  await call(e, '/state'); resetInvSchemaCache(); await call(e, '/state');
  const rows = e.inv.prepare(`SELECT date FROM inv_tx WHERE item_id = ? AND kind = 'prepaid_in' AND deleted_at IS NULL`).all(it.id);
  assert.deepEqual(rows.map(r => r.date), ['2026-11-06']);
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 306);
});

test('invoice = same day + same vendor: one photo for many items, other vendor or other day kept apart', async () => {
  const e = env(); const objects = new Map();
  e.BUCKET = { async put(k, v) { objects.set(k, v); }, async get(k) { return objects.has(k) ? { body: objects.get(k) } : null; }, async delete(k) { objects.delete(k); } };
  await call(e, '/state');
  const byVendor = e.inv.prepare(`SELECT vendor_id, group_concat(id) AS ids FROM inv_items WHERE vendor_id IS NOT NULL AND active = 1 AND id NOT IN (SELECT DISTINCT item_id FROM inv_options o JOIN inv_items i2 ON i2.id = o.item_id WHERE 0) GROUP BY vendor_id HAVING count(*) >= 2`).all();
  const prepaid = new Set(e.inv.prepare(`SELECT id FROM inv_items WHERE vendor_stock > 0 OR id IN (SELECT item_id FROM inv_tx WHERE kind = 'prepaid_buy')`).all().map(r => r.id));
  const vA = byVendor.map(v => ({ v: v.vendor_id, ids: v.ids.split(',').map(Number) })).find(v => v.ids.filter(i => !prepaid.has(i)).length >= 2);
  const [a1, a2] = vA.ids.filter(i => !prepaid.has(i));
  const b1 = e.inv.prepare(`SELECT id FROM inv_items WHERE vendor_id IS NOT NULL AND vendor_id <> ? AND active = 1`).all(vA.v).map(r => r.id).find(i => !prepaid.has(i));
  const rcv = async (id, date) => { const r = await call(e, '/receive', 'POST', { item_id: id, actual_qty: 2, amount: 1000, date }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.tx_id; };
  const t1 = await rcv(a1, '2026-10-21'), t2 = await rcv(a2, '2026-10-21'), tOther = await rcv(b1, '2026-10-21'), tLater = await rcv(a1, '2026-10-22');
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const up = async (ids, group) => { const fd = new FormData(); fd.append('file', new File([jpg], 'inv.jpg', { type: 'image/jpeg' })); fd.append('tx_ids', ids.join(',')); if (group) fd.append('group', '1');
    const r = await handleApi(new Request('https://site.test/api/inventory/invoices', { method: 'POST', headers: authH(), body: fd }), e); return { status: r.status, data: await r.json() }; };
  // 다른 업체·다른 날짜는 한 명세서로 못 묶음
  assert.equal((await up([t1, tOther])).status, 400);
  assert.equal((await up([t1, tLater])).status, 400);
  // 입고확정과 함께 올린 사진(group): 같은 날·같은 업체 기록에만 함께, 품목·수량 기록은 각각 그대로
  const g = await up([t1], true);
  assert.equal(g.status, 200); assert.equal(g.data.linked, 2);
  const links = id => e.inv.prepare('SELECT invoice_id FROM inv_invoice_links WHERE tx_id = ?').all(id).map(r => r.invoice_id);
  assert.deepEqual(links(t1), [g.data.id]); assert.deepEqual(links(t2), [g.data.id]);
  assert.deepEqual(links(tOther), []); assert.deepEqual(links(tLater), []);
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_tx WHERE id IN (?, ?) AND qty = 2`).get(t1, t2).n, 2);
  // 이미 올린 명세서에 다른 업체 기록을 거는 것도 막음
  assert.equal((await call(e, `/invoices/${g.data.id}/links`, 'POST', { tx_ids: [tOther] })).status, 400);
  // 사진 없이 같은 날·같은 업체 입고를 더 받으면 그 명세서에 함께
  const t3 = await rcv(a2, '2026-10-21');
  assert.equal((await call(e, '/invoices/join', 'POST', { tx_id: t3 })).data.linked, true);
  assert.deepEqual(links(t3), [g.data.id]);
  assert.equal((await call(e, '/invoices/join', 'POST', { tx_id: tOther })).data.linked, false);
  assert.equal(objects.size, 1); // 사진은 한 번만
});

test('splitfix1: 10/22 lumped 피부미소 입고 is split into 4 items as on the invoice, counted 해면 stays', async () => {
  const e = env(); await call(e, '/state');
  const sp = item(e, '일회용해면');
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-10-21', closing: { [sp.id]: 2 } })).status, 200);
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-10-26', closing: { [sp.id]: 35 } })).status, 200);
  const cut = item(e, '절단솜4x6');
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, invoice, memo, created_by, created_at) VALUES ('2026-10-22', 'in', ?, 0, 0, 67500, 0, 0, 1, '받기 목록: 절단솜 4×6 외 3건(4개 품목) · 품목별 수량 확인 필요', '예전 앱', 1)`).run(cut.id);
  const before = Object.fromEntries(['거즈30x35', '절단솜4x6', '비절단솜4x30'].map(n => [n, item(e, n).hospital_stock]));
  e.inv.prepare(`UPDATE inv_meta SET value = replace(value, 'splitfix1', '') WHERE key = 'fixes'`).run();
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  const rows = e.inv.prepare(`SELECT i.name, t.qty, t.amount, t.invoice FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.date = '2026-10-22' AND t.kind = 'in' ORDER BY t.id`).all().map(r => ({ ...r }));
  assert.deepEqual(rows, [{ name: '일회용해면', qty: 60, amount: 270000, invoice: 1 }, { name: '거즈30x35', qty: 2, amount: 13000, invoice: 1 }, { name: '절단솜4x6', qty: 5, amount: 42500, invoice: 1 }, { name: '비절단솜4x30', qty: 1, amount: 8500, invoice: 1 }]);
  assert.equal(item(e, '일회용해면').hospital_stock, 35); // 10/26에 센 수량 그대로
  assert.equal(item(e, '거즈30x35').hospital_stock, before['거즈30x35'] + 2);
  assert.equal(item(e, '절단솜4x6').hospital_stock, before['절단솜4x6'] + 5);
  assert.equal(item(e, '비절단솜4x30').hospital_stock, before['비절단솜4x30'] + 1);
  // 한 번만
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_tx WHERE deleted_at IS NULL AND date = '2026-10-22' AND kind = 'in'`).get().n, 4);
});

test('report: a past month shows stock and 업체 보관 잔량 at that month end, this month shows now', async () => {
  const e = env(); await call(e, '/state');
  const g = item(e, 'GA20%');
  await call(e, '/receive', 'POST', { item_id: g.id, actual_qty: 3, amount: 1000, date: '2026-10-05' });
  await call(e, '/receive', 'POST', { item_id: g.id, actual_qty: 4, amount: 1000, date: '2026-11-02' });
  const pp = item(e, '보관용 3종 시트팩');
  const o300 = e.inv.prepare(`SELECT id FROM inv_options WHERE item_id = ? AND qty = 300`).get(pp.id);
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: pp.vendor_stock + 10, option_id: o300.id, date: '2026-11-03' });
  const oct = (await call(e, '/report?month=2026-10')).data, nov = (await call(e, '/report?month=2026-11')).data;
  assert.equal(oct.as_of, '2026-10-31'); assert.equal(nov.as_of, new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7) > '2026-11' ? '2026-11-30' : null); // 12월부터는 11월도 지난달
  const v = r => r.prepaid.find(p => p.id === pp.id).vendor_stock;
  assert.equal(v(nov) - v(oct), item(e, '보관용 3종 시트팩').vendor_stock - pp.vendor_stock); // 11월 선결제는 10월 말 잔량에 안 들어감
  assert.equal(v(oct), pp.vendor_stock);
  assert.ok(item(e, '보관용 3종 시트팩').vendor_stock > pp.vendor_stock); // 11월 선결제가 실제로 들어감
});

test('입고 취소: stock back only, record + invoice + payment kept, once only, counted day stays, prepaid restores 업체 보관 잔량', async () => {
  const e = env(); const objects = new Map();
  e.BUCKET = { async put(k, v) { objects.set(k, v); }, async get(k) { return objects.has(k) ? { body: objects.get(k) } : null; }, async delete(k) { objects.delete(k); } };
  await call(e, '/state');
  const g = item(e, 'GA20%'); const h0 = g.hospital_stock;
  const r = await call(e, '/receive', 'POST', { item_id: g.id, actual_qty: 5, amount: 50000, date: '2026-11-03' });
  const fd = new FormData(); fd.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])], 'a.jpg', { type: 'image/jpeg' })); fd.append('tx_ids', String(r.data.tx_id));
  await handleApi(new Request('https://site.test/api/inventory/invoices', { method: 'POST', headers: authH(), body: fd }), e);
  assert.equal((await call(e, `/tx/${r.data.tx_id}/cancel`, 'POST', {})).status, 400); // 사유 필수
  assert.equal((await call(e, `/tx/${r.data.tx_id}/cancel`, 'POST', { reason: '반품' })).status, 200);
  assert.equal(item(e, 'GA20%').hospital_stock, h0);
  assert.equal((await call(e, `/tx/${r.data.tx_id}/cancel`, 'POST', { reason: '반품' })).data.unchanged, true); // 두 번째는 반영 안 함
  assert.equal(item(e, 'GA20%').hospital_stock, h0);
  const t = e.inv.prepare('SELECT * FROM inv_tx WHERE id = ?').get(r.data.tx_id);
  assert.ok(t.cancelled_at); assert.equal(t.cancel_reason, '반품'); assert.equal(t.cancelled_by, 'u1'); assert.equal(t.deleted_at, null); assert.equal(t.amount, 50000);
  assert.equal(objects.size, 1); // 명세서 그대로
  const rep = (await call(e, '/report?month=2026-11')).data;
  assert.equal(rep.spend_general, 50000); assert.equal(rep.in_count, 0); // 결제는 그대로, 입고 건수에서 빠짐
  assert.ok(rep.inbound.find(x => x.cancelled_at));
  assert.equal((await call(e, `/tx/${r.data.tx_id}`, 'PATCH', { actual_qty: 3 })).status, 400); // 취소한 줄은 수량 수정 안 됨
  // 선결제 입고 취소 → 업체 보관 잔량 복구
  const pp = item(e, '보관용 3종 시트팩');
  const o300 = e.inv.prepare(`SELECT id FROM inv_options WHERE item_id = ? AND qty = 300`).get(pp.id);
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: pp.vendor_stock + 100, option_id: o300.id, date: '2026-11-04' });
  const ord = (await call(e, '/state')).data.orders.find(o => o.item_id === pp.id && o.prepaid && o.status === 'ordered');
  const before = item(e, '보관용 3종 시트팩');
  const pr = await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 100, date: '2026-11-05' });
  assert.equal((await call(e, `/tx/${pr.data.tx_id}/cancel`, 'POST', { reason: '잘못 받음' })).status, 200);
  const after = item(e, '보관용 3종 시트팩');
  assert.deepEqual([after.hospital_stock, after.vendor_stock], [before.hospital_stock, before.vendor_stock]);
  assert.equal(e.inv.prepare('SELECT status FROM inv_orders WHERE id = ?').get(ord.id).status, 'ordered'); // 다시 받을 수 있게
  // 센 날 뒤 취소: 그 날 센 수량은 그대로
  await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 100, date: '2026-11-05' });
  const r2 = e.inv.prepare(`SELECT max(id) AS id FROM inv_tx WHERE order_id = ?`).get(ord.id).id;
  assert.equal((await call(e, '/daily', 'POST', { date: '2026-11-06', used: { [pp.id]: 0 }, closing: { [pp.id]: 50 }, opening: { [pp.id]: 50 } })).status, 200);
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 50);
  await call(e, `/tx/${r2}/cancel`, 'POST', { reason: '반품' });
  assert.equal(item(e, '보관용 3종 시트팩').hospital_stock, 50);
});

test('최종 수정일·수정자: qty/date/memo edits stamp the row; delete keeps the row', async () => {
  const e = env(); await call(e, '/state');
  const g = item(e, 'GA20%');
  const r = await call(e, '/receive', 'POST', { item_id: g.id, actual_qty: 5, amount: 1000, date: '2026-11-03' });
  assert.equal(e.inv.prepare('SELECT updated_at FROM inv_tx WHERE id = ?').get(r.data.tx_id).updated_at, null);
  await call(e, `/tx/${r.data.tx_id}`, 'PATCH', { actual_qty: 4 });
  const t = e.inv.prepare('SELECT updated_at, updated_by FROM inv_tx WHERE id = ?').get(r.data.tx_id);
  assert.ok(t.updated_at); assert.equal(t.updated_by, 'u1');
  const row = (await call(e, '/tx?from=2026-11-01&to=2026-11-30')).data.rows.find(x => x.id === r.data.tx_id);
  assert.equal(row.updated_by, 'u1');
  await call(e, `/tx/${r.data.tx_id}`, 'DELETE');
  assert.ok(e.inv.prepare('SELECT deleted_at FROM inv_tx WHERE id = ?').get(r.data.tx_id).deleted_at);
});

test('aladdin1: 알라딘 필링 prices + one order option, vendor pays by card or transfer; vendor payment info saved from the app', async () => {
  const e = env(); await call(e, '/state');
  const p = id => e.inv.prepare('SELECT price FROM inv_items WHERE id = ?').get(id).price;
  assert.deepEqual([p(1030), p(1031), p(1029)], [979000, 44000, 169000]); // 액티베이터는 2026-11-13부터 169,000원(aladdin2)
  assert.equal(e.inv.prepare('SELECT amount FROM inv_options WHERE item_id = 1029 AND active = 1').get().amount, 169000);
  assert.equal(e.inv.prepare('SELECT amount FROM inv_options WHERE item_id = 1030 AND active = 1').get().amount, 979000);
  assert.equal(e.inv.prepare('SELECT payment_method FROM inv_vendors WHERE id = 7').get().payment_method, '카드결제·계좌입금');
  const r = await call(e, '/vendors', 'POST', { id: 7, company: '테스트상사', payment_method: '카드결제·계좌입금', bank: '테스트은행', account: '000-00-0000', holder: '홍길동' });
  assert.equal(r.status, 200);
  const v = e.inv.prepare('SELECT bank, account, holder FROM inv_vendors WHERE id = 7').get();
  assert.deepEqual([v.bank, v.account, v.holder], ['테스트은행', '000-00-0000', '홍길동']);
  assert.equal((await call(e, '/vendors', 'POST', { id: 99999 })).status, 404);
});

test('user 11-12: new vendor saved with a new item, period options, general keep and bring-in with first payment dates', async () => {
  const e = env(); await call(e, '/state');
  // 새 업체 + 새 품목 한 번에(결제 방법·시점 필수, 카드는 늘 주문 시)
  assert.equal((await call(e, '/items', 'POST', { name: '비타민 앰플', stock_unit: 'ea', order_unit: 'box', pack_qty: 10, price: 55000, new_vendor: { name: '테스트업체' } })).status, 400);
  assert.equal((await call(e, '/items', 'POST', { name: '비타민 앰플', stock_unit: 'ea', order_unit: 'box', pack_qty: 10, price: 55000, new_vendor: { name: '테스트업체', payment_method: '계좌입금' } })).status, 400);
  const r = await call(e, '/items', 'POST', { name: '비타민 앰플', stock_unit: 'ea', order_unit: 'box', pack_qty: 10, price: 55000, new_vendor: { name: '테스트업체', company: '(주)테스트', payment_method: '계좌입금', pay_timing: 'month', bank: 'X은행', account: '1', holder: '홍' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const v = r.data.vendors.find(x => x.name === '테스트업체');
  assert.deepEqual([v.payment_method, v.pay_timing, v.bank], ['계좌입금', 'month', 'X은행']);
  const amp = r.data.items.find(i => i.name === '비타민 앰플');
  assert.equal(amp.vendor_id, v.id);
  assert.deepEqual(amp.options.map(o => [o.qty, o.amount]), [[10, 55000]]); // 주문단위 1개 = 단가 조건
  const card = await call(e, '/items', 'POST', { name: '카드품목', new_vendor: { name: '카드업체', payment_method: '카드결제', pay_timing: 'month' } });
  assert.equal(card.data.vendors.find(x => x.name === '카드업체').pay_timing, 'order');
  assert.equal((await call(e, '/items', 'POST', { name: 'x', new_vendor: { name: '테스트업체', payment_method: '카드결제' } })).status, 400); // 같은 이름
  // 업체 정보 수정: 결제 시점을 안 보내면 그대로
  await call(e, '/vendors', 'POST', { id: v.id, name: '테스트업체', company: '(주)테스트2', payment_method: '계좌입금', bank: 'Y은행', account: '2', holder: '김' });
  assert.equal(e.inv.prepare('SELECT pay_timing, bank FROM inv_vendors WHERE id = ?').get(v.id).bank, 'Y은행');
  assert.equal(e.inv.prepare('SELECT pay_timing FROM inv_vendors WHERE id = ?').get(v.id).pay_timing, 'month');
  // 기간 옵션: 기간 밖이면 주문 안 됨
  const it = item(e, '일회용해면');
  const opts = (await call(e, '/options', 'POST', { item_id: it.id, label: '10+1', qty: 10, bonus_qty: 1, amount: 41000, start_date: '2026-11-01', end_date: '2026-11-30' })).data.items.find(i => i.id === it.id).options;
  const ev = opts.find(o => o.label === '10+1');
  assert.deepEqual([ev.start_date, ev.end_date, ev.prepaid], ['2026-11-01', '2026-11-30', 0]);
  assert.equal((await call(e, '/options', 'POST', { item_id: it.id, qty: 1, amount: 1, start_date: '2026-11-30', end_date: '2026-11-01' })).status, 400);
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: ev.id, count: 1, date: '2026-12-01' })).status, 400);
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: ev.id, count: 1, date: '2026-11-12' })).status, 200);
  const ord = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
  // 받을 때 일부 업체 보관: 도착 5 · 업체 보관 6 → 병원재고 +5, 업체 보관 +6, 결제는 한 번
  const h0 = item(e, '일회용해면').hospital_stock;
  assert.equal((await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 5, keep_qty: 7, date: '2026-11-12' })).status, 400); // 11개 넘음
  const rc = await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 5, keep_qty: 6, date: '2026-11-12' });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.deepEqual([item(e, '일회용해면').hospital_stock, item(e, '일회용해면').vendor_stock], [h0 + 5, 6]);
  assert.equal((await call(e, '/state')).data.orders.find(o => o.id === ord.id), undefined); // 다 받음(도착 + 보관)
  const inTx = e.inv.prepare('SELECT * FROM inv_tx WHERE id = ?').get(rc.data.tx_id);
  assert.deepEqual([inTx.qty, inTx.hospital_delta, inTx.vendor_delta, inTx.amount], [5, 5, 6, 41000]);
  assert.match(inTx.memo, /도착 5 · 업체 보관 6/);
  assert.equal((await call(e, '/tx/' + inTx.id, 'PATCH', { actual_qty: 4 })).status, 400); // 업체 보관 있는 입고는 수량 고치기 막음
  // 나중에 가져오기: 결제 없음, 처음 결제한 날짜(주문일 — 피부미소는 결제 시점 미정이라 결제금액이 걸린 입고일)
  const k1 = await call(e, '/receive', 'POST', { from_prepaid: true, item_id: it.id, actual_qty: 3, date: '2026-11-20' });
  assert.equal(k1.status, 200, JSON.stringify(k1.data));
  assert.deepEqual([item(e, '일회용해면').hospital_stock, item(e, '일회용해면').vendor_stock], [h0 + 8, 3]);
  assert.equal(e.inv.prepare('SELECT amount FROM inv_tx WHERE id = ?').get(k1.data.tx_id).amount, 0);
  const log = (await call(e, '/tx?from=2026-11-01&to=2026-11-30')).data.rows;
  const kr = log.find(t => t.id === k1.data.tx_id);
  assert.deepEqual(kr.sources.map(s => [s.date, s.kind, s.qty]), [['2026-11-12', 'paid', 3]]);
  assert.equal(kr.vendor_asof, 3);
  assert.equal(log.find(t => t.id === inTx.id).vendor_asof, 6);
  // 업체 보관에 맡긴 것을 이미 가져왔으면 그 입고는 취소 못 함(잔량이 마이너스가 되므로)
  await call(e, '/receive', 'POST', { from_prepaid: true, item_id: it.id, actual_qty: 3, date: '2026-11-21' });
  assert.equal((await call(e, `/tx/${inTx.id}/cancel`, 'POST', { reason: '반품' })).status, 409);
  // 거래 중단·재개: 목록에는 남고(active 0), 기록은 그대로
  const st = await call(e, '/vendors', 'POST', { id: v.id, active: 0 });
  assert.equal(st.data.vendors.find(x => x.id === v.id).active, 0);
  assert.equal(item(e, '비타민 앰플').active, 1);
  assert.equal((await call(e, '/vendors', 'POST', { id: v.id, active: 1 })).data.vendors.find(x => x.id === v.id).active, 1);
});

test('user 11-12: prepaid bring-in uses the oldest payment first and shows both dates when it spans two', async () => {
  const e = env(); await call(e, '/state');
  const pp = item(e, '보관용 3종 시트팩');
  const o300 = (await call(e, '/state')).data.items.find(i => i.id === pp.id).options.find(o => o.prepaid && o.qty === 300);
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: 200, option_id: o300.id, date: '2026-10-02' });
  let ord = (await call(e, '/state')).data.orders.find(o => o.item_id === pp.id);
  await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 200, date: '2026-10-03' });
  await call(e, '/prepaid-order', 'POST', { item_id: pp.id, qty: 300, option_id: o300.id, date: '2026-11-05' }); // 10/2분 100 + 11/5분 200
  ord = (await call(e, '/state')).data.orders.find(o => o.item_id === pp.id);
  const r = await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 300, date: '2026-11-06' });
  const rows = (await call(e, '/tx?from=2026-10-01&to=2026-11-30')).data.rows;
  assert.deepEqual(rows.find(t => t.kind === 'prepaid_in' && t.date === '2026-10-03').sources.map(s => [s.date, s.qty]), [['2026-10-02', 200]]);
  assert.deepEqual(rows.find(t => t.id === r.data.tx_id).sources.map(s => [s.date, s.kind, s.qty]), [['2026-10-02', 'prepaid', 100], ['2026-11-05', 'prepaid', 200]]);
  // 결제 내역: 하라셀(월말 결제) — 이번 달은 결제 예정, 결제일 = 그 달 말일
  const rep = (await call(e, '/report?month=2026-11')).data;
  const h = rep.payments.find(p => p.name === '하라셀');
  assert.deepEqual([h.when, h.amount, h.pay_dates[0], h.in_dates], ['월말 결제', 450000, '2026-11-30', ['2026-11-06']]);
  assert.equal(h.status, '결제 예정');
  assert.deepEqual(h.lines.map(l => [l.date, l.qty, l.note]), [['2026-11-05', 300, '선결제'], ['2026-11-06', 300, '업체 보관에서 입고']]);
  assert.equal(rep.payments.find(p => p.name === '닥터슈라클').status, '결제 없음');
  assert.equal(rep.payments.find(p => p.name === '닥터슈라클').when, '결제 시점 미정');
});

test('dupfix1: splitfix1 run twice (two first requests at once) — extra 10/22 rows removed, stock back, counted 해면 stays, runs once', async () => {
  const e = env(); await call(e, '/state');
  const sp = item(e, '일회용해면');
  await call(e, '/daily', 'POST', { date: '2026-10-21', closing: { [sp.id]: 2 } });
  await call(e, '/daily', 'POST', { date: '2026-10-26', closing: { [sp.id]: 35 } });
  const cut = item(e, '절단솜4x6');
  const lump = () => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, invoice, memo, created_by, created_at) VALUES ('2026-10-22', 'in', ?, 0, 0, 67500, 0, 0, 1, '받기 목록: 절단솜 4×6 외 3건(4개 품목) · 품목별 수량 확인 필요', '예전 앱', 1)`).run(cut.id);
  const before = Object.fromEntries(['거즈30x35', '절단솜4x6', '비절단솜4x30'].map(n => [n, item(e, n).hospital_stock]));
  // splitfix1을 두 번 돌린 상태 만들기: 한 번 돌고, 같은 묶음 한 줄이 또 있는 채로 한 번 더(dupfix1은 막아 둠)
  const fx = f => e.inv.prepare(`UPDATE inv_meta SET value = ? WHERE key = 'fixes'`).run(f(e.inv.prepare(`SELECT value FROM inv_meta WHERE key = 'fixes'`).get().value));
  lump(); fx(v => v.replaceAll('splitfix1', '').replaceAll('dupfix1', '') + ' dupfix1'); await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  lump(); fx(v => v.replace('splitfix1', '')); await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_tx WHERE deleted_at IS NULL AND date = '2026-10-22' AND kind = 'in'`).get().n, 8);
  fx(v => v.replaceAll('dupfix1', '')); e.inv.prepare(`DELETE FROM inv_meta WHERE key = 'lock_dupfix1'`).run(); await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  const live = () => e.inv.prepare(`SELECT i.name, t.qty, t.amount FROM inv_tx t JOIN inv_items i ON i.id = t.item_id WHERE t.deleted_at IS NULL AND t.date = '2026-10-22' AND t.kind = 'in' ORDER BY t.id`).all().map(r => ({ ...r }));
  assert.deepEqual(live(), [{ name: '일회용해면', qty: 60, amount: 270000 }, { name: '거즈30x35', qty: 2, amount: 13000 }, { name: '절단솜4x6', qty: 5, amount: 42500 }, { name: '비절단솜4x30', qty: 1, amount: 8500 }]);
  assert.equal(item(e, '일회용해면').hospital_stock, 35);
  for (const [n, q] of [['거즈30x35', 2], ['절단솜4x6', 5], ['비절단솜4x30', 1]]) assert.equal(item(e, n).hospital_stock, before[n] + q, n);
  const rep = (await call(e, '/report?month=2026-10')).data;
  assert.equal(rep.inbound.filter(r => r.date === '2026-10-22' && r.kind === 'in').length, 4);
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  assert.equal(live().length, 4);
});

test('stopvend1: 간호팀·셀퓨전씨·에스트라·쿠팡 stopped — gone from the report payments, items and records stay', async () => {
  const e = env(); const st = (await call(e, '/state')).data;
  for (const n of ['간호팀', '셀퓨전씨', '쿠팡']) assert.equal(st.vendors.find(v => v.name === n).active, 0, n);
  // 에스트라는 2026-11-25 세라마이드 시트마스크(샘플 0원)로 다시 거래 중(estra1)
  assert.equal(st.vendors.find(v => v.name === '에스트라').active, 1);
  const cm = st.items.find(i => i.name === '세라마이드 시트마스크');
  assert.deepEqual([cm.vendor_name, cm.price, cm.hospital_stock], ['에스트라', 0, 0]);
  assert.equal(st.vendors.find(v => v.name === '닥터슈라클').active, 1);
  const names = (await call(e, '/report?month=2026-10')).data.payments.map(p => p.name);
  for (const n of ['간호팀', '셀퓨전씨', '쿠팡']) assert.ok(!names.includes(n), n);
  assert.ok(st.items.some(i => i.vendor_name === '쿠팡'));
});

test('user 11-20: 팀장 결제 vendors show in report but stay out of totals; 월말 결제 status tag toggles 결제 완료', async () => {
  const e = env(); await call(e, '/state');
  assert.equal(e.inv.prepare('SELECT pay_timing FROM inv_vendors WHERE id = 16').get().pay_timing, 'leader'); // 바이더퀄리티 = 팀장 결제
  const a = await call(e, '/items', 'POST', { name: '팀장품목', stock_unit: 'ea', price: 10000, new_vendor: { name: '팀장업체', payment_method: '카드결제', pay_timing: 'leader' } });
  const b = await call(e, '/items', 'POST', { name: '월말품목', stock_unit: 'ea', price: 20000, new_vendor: { name: '월말업체', payment_method: '계좌입금', pay_timing: 'month' } });
  const lv = a.data.vendors.find(v => v.name === '팀장업체'), mv = b.data.vendors.find(v => v.name === '월말업체');
  assert.equal(lv.pay_timing, 'leader');
  const before = (await call(e, '/report?month=2026-11')).data.spend_total;
  for (const [nm, d] of [['팀장품목', '2026-11-10'], ['월말품목', '2026-11-11']]) {
    const it = item(e, nm); const opt = e.inv.prepare('SELECT id FROM inv_options WHERE item_id = ? AND active = 1').get(it.id);
    assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 1, date: d })).status, 200);
    const ord = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
    assert.equal((await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 1, date: d })).status, 200);
  }
  let rep = (await call(e, '/report?month=2026-11')).data;
  const L = rep.payments.find(p => p.vendor_id === lv.id), M = rep.payments.find(p => p.vendor_id === mv.id);
  assert.deepEqual([L.status, L.amount, L.can_mark], ['팀장 결제', 10000, false]);
  assert.deepEqual([M.status, M.can_mark], ['결제 예정', true]);
  assert.equal(rep.spend_total - before, 20000); // 팀장 결제 10,000원은 지출에서 빠짐
  assert.equal(rep.pay_leader, 10000);
  assert.equal((await call(e, '/paid', 'POST', { vendor_id: mv.id, month: '2026-11', paid: true })).status, 200);
  rep = (await call(e, '/report?month=2026-11')).data;
  assert.equal(rep.payments.find(p => p.vendor_id === mv.id).status, '결제 완료');
  assert.ok(rep.pay_done >= 20000);
  await call(e, '/paid', 'POST', { vendor_id: mv.id, month: '2026-11', paid: false });
  assert.equal((await call(e, '/report?month=2026-11')).data.payments.find(p => p.vendor_id === mv.id).status, '결제 예정');
  assert.equal((await call(e, '/paid', 'POST', { vendor_id: mv.id, month: '11월' })).status, 400);
});

test('user 11-25: 일일 마감 체크 두 개(usage_only) · 샘플(0원) 일일재고 품목은 월말 재고 확인에서 빠짐', async () => {
  const e = env(); await call(e, '/state');
  const a = await call(e, '/items', 'POST', { name: '샘플마스크', stock_unit: 'ea', price: 0, daily_mode: 'usage_only' });
  const b = await call(e, '/items', 'POST', { name: '유료마스크', stock_unit: 'ea', price: 1000, daily_mode: 'usage_only' });
  const s = a.data.items.find(i => i.name === '샘플마스크'), p = b.data.items.find(i => i.name === '유료마스크');
  assert.equal(s.daily_mode, 'usage_only');
  const stock = (await call(e, '/report?month=2026-11')).data.stock.map(x => x.name);
  assert.ok(!stock.includes('샘플마스크')); assert.ok(stock.includes('유료마스크'));
  assert.ok(p);
});

test('user 11-29: 지난 기록 넣기 — 1~5월 입고는 지출(월말·연말)에 잡히고 병원재고·업체 보관 잔량은 그대로', async () => {
  const e = env(); await call(e, '/state');
  const b = await call(e, '/items', 'POST', { name: '지난품목', stock_unit: 'ea', price: 10000, new_vendor: { name: '지난업체', payment_method: '계좌입금', pay_timing: 'month' } });
  const it = b.data.items.find(i => i.name === '지난품목');
  const stock0 = item(e, '지난품목').hospital_stock, vend0 = item(e, '지난품목').vendor_stock;
  const file = { format: 'dachaeum-past-receipts', rows: [{ date: '2026-03-05', vendor: '지난업체', item: '지난품목', qty: 3, amount: 30000 }, { date: '2026-05-20', vendor: '지난업체', item: '지난품목', qty: 2, bonus_qty: 1, amount: 20000, memo: '명세서 5/20' }] };
  const r = await call(e, '/past-records', 'POST', file);
  assert.equal(r.status, 200); assert.deepEqual([r.data.added, r.data.skipped], [2, 0]);
  assert.equal(item(e, '지난품목').hospital_stock, stock0); assert.equal(item(e, '지난품목').vendor_stock, vend0);
  const mar = (await call(e, '/report?month=2026-03')).data;
  assert.equal(mar.spend_total, 30000);
  const row = mar.payments.find(p => p.name === '지난업체');
  assert.equal(row.status, '결제 완료'); // 지난 달 월말 결제는 결제 완료로
  assert.equal(row.lines[0].invoice, 'missing'); // 명세서는 사진을 올려야 등록
  assert.equal((await call(e, '/report?month=2026-05')).data.spend_total, 20000);
  // 다시 넣어도 두 번 안 들어감
  const again = await call(e, '/past-records', 'POST', file);
  assert.deepEqual([again.data.added, again.data.skipped], [0, 2]);
  // 이름이 없으면 하나도 안 넣음
  const bad = await call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: [{ date: '2026-04-01', vendor: '지난업체', item: '지난품목', qty: 1, amount: 1 }, { date: '2026-04-01', item: '없는품목', qty: 1, amount: 1 }] });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /없는품목/);
  assert.equal((await call(e, '/report?month=2026-04')).data.spend_total, 0);
  // 수량은 못 고침, 지우면 지출에서 빠지고 재고는 그대로
  const tx = e.inv.prepare(`SELECT id FROM inv_tx WHERE item_id = ? AND date = '2026-03-05'`).get(it.id);
  assert.equal((await call(e, `/tx/${tx.id}`, 'PATCH', { actual_qty: 5 })).status, 400);
  assert.equal((await call(e, `/tx/${tx.id}`, 'DELETE')).status, 200);
  assert.equal((await call(e, '/report?month=2026-03')).data.spend_total, 0);
  assert.equal(item(e, '지난품목').hospital_stock, stock0);
  // 미래 날짜는 안 됨
  assert.equal((await call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: [{ date: '2099-01-01', vendor: '지난업체', item: '지난품목', qty: 1, amount: 1 }] })).status, 400);
});

test('user 12-24: 지난 기록 — new_item 줄은 숨긴 품목으로 만들어 지출·결제 내역에 잡히고 품목 목록에는 안 보임', async () => {
  const e = env(); await call(e, '/state');
  await call(e, '/items', 'POST', { name: '있는품목', stock_unit: 'ea', price: 1000, new_vendor: { name: '예전업체', payment_method: '계좌입금', pay_timing: 'month' } });
  const file = { format: 'dachaeum-past-receipts', rows: [
    { date: '2025-02-05', vendor: '예전업체', item: '예전 마스크', new_item: true, qty: 20, bonus_qty: 10, amount: 495000 },
    { date: '2025-04-21', vendor: '예전업체', item: '예전 마스크', new_item: true, qty: 2, amount: 74800 },
    { date: '2025-04-21', vendor: '예전업체', item: '있는품목', qty: 3, amount: 3000 }] };
  const r = await call(e, '/past-records', 'POST', file);
  assert.equal(r.status, 200); assert.deepEqual([r.data.added, r.data.new_items], [3, 1]);
  const st = (await call(e, '/state')).data;
  assert.ok(!st.items.some(i => i.name === '예전 마스크'));
  assert.equal((await call(e, '/report?month=2025-02')).data.spend_total, 495000);
  const apr = (await call(e, '/report?month=2025-04')).data;
  assert.equal(apr.spend_total, 77800);
  assert.equal(apr.payments.find(p => p.name === '예전업체').lines.length, 2);
  // 다시 넣어도 품목·기록이 두 번 안 생김
  const again = await call(e, '/past-records', 'POST', file);
  assert.deepEqual([again.data.added, again.data.skipped, again.data.new_items], [0, 3, 0]);
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_items WHERE name = '예전 마스크'`).get().n, 1);
  // 업체가 없거나 new_item 표시가 없으면 넣지 않음
  assert.equal((await call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: [{ date: '2025-03-01', vendor: '예전업체', item: '또없는품목', qty: 1, amount: 1 }] })).status, 400);
  assert.equal((await call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: [{ date: '2025-03-01', vendor: '없는업체', item: 'x', new_item: true, qty: 1, amount: 1 }] })).status, 400);
});

test('user 11-29: 지난 기록 — 선결제 품목의 돈 나간 줄은 선결제 신규 구매로, 업체 보관 잔량은 그대로', async () => {
  const e = env(); await call(e, '/state');
  const it = e.inv.prepare(`SELECT * FROM inv_items WHERE prepaid = 1 LIMIT 1`).get();
  const v = e.inv.prepare('SELECT name FROM inv_vendors WHERE id = ?').get(it.vendor_id);
  const r = await call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: [{ date: '2026-03-10', vendor: v.name, item: it.name, qty: 500, amount: 500000 }, { date: '2026-03-10', vendor: v.name, item: it.name, qty: 10, amount: 0 }] });
  assert.equal(r.status, 200); assert.equal(r.data.added, 2);
  const after = e.inv.prepare('SELECT hospital_stock, vendor_stock FROM inv_items WHERE id = ?').get(it.id);
  assert.deepEqual([after.hospital_stock, after.vendor_stock], [it.hospital_stock, it.vendor_stock]);
  const rep = (await call(e, '/report?month=2026-03')).data;
  assert.equal(rep.spend_prepaid, 500000); assert.equal(rep.spend_total, 500000);
  const row = rep.payments.find(p => p.name === v.name);
  assert.equal(row.lines.length, 2); assert.equal(row.lines.find(l => l.note === '선결제').qty, 500);
  assert.equal((await call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: [{ date: '2026-03-10', vendor: v.name, item: it.name, qty: 500, amount: 500000 }] })).data.skipped, 1);
});

test('check: 결제 시점 미정·방문결제 업체의 주문 입고 금액도 월말 지출에 잡힘 (NULL 비교로 빠지던 것)', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '알로에 베라 젤 1200ml'); // 히스토랩 = 방문결제 · 결제 시점 미정
  assert.equal(e.inv.prepare('SELECT pay_timing FROM inv_vendors WHERE id = ?').get(it.vendor_id).pay_timing, null);
  const opt = e.inv.prepare('SELECT id, amount FROM inv_options WHERE item_id = ? AND active = 1').get(it.id);
  const before = (await call(e, '/report?month=2026-11')).data.spend_total;
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: opt.id, count: 2, date: '2026-11-03' })).status, 200);
  const ord = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
  assert.equal((await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 2, date: '2026-11-04' })).status, 200);
  assert.equal((await call(e, '/report?month=2026-11')).data.spend_total - before, opt.amount * 2);
});

test('user 11-29: milkfix1 — 쎄라덤 8/11 입고를 쿠컴버 클렌징 밀크로 옮김(밀크 4 · 토너 0 그대로 · 지출 그대로)', async () => {
  const e = env(); await call(e, '/state');
  const toner = item(e, '쿠컴버 토너 1000ml');
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, memo, created_by, created_at) VALUES ('2026-08-11','in',?,3,0,138600,3,0,3,0,'쎄라덤','u',1)`).run(toner.id);
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, memo, created_by, created_at) VALUES ('2026-11-24','adjust',?,5,0,NULL,-3,0,0,0,'11월실사','u',2)`).run(toner.id);
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 0 WHERE id = ?').run(toner.id);
  const before = e.inv.prepare('SELECT coalesce(sum(hospital_delta),0) s FROM inv_tx WHERE item_id = ? AND deleted_at IS NULL').get(toner.id).s;
  const spend0 = (await call(e, '/report?month=2026-08')).data.spend_total;
  const f = e.inv.prepare(`SELECT value FROM inv_meta WHERE key = 'fixes'`).get().value;
  e.inv.prepare(`UPDATE inv_meta SET value = ? WHERE key = 'fixes'`).run(f.replace(' milkfix1', '').replace('milkfix1', ''));
  e.inv.prepare(`DELETE FROM inv_meta WHERE key = 'lock_milkfix1'`).run();
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  const milk = item(e, '쿠컴버 클렌징 밀크 1000ml');
  assert.ok(milk); assert.equal(milk.hospital_stock, 4); assert.equal(milk.price, 46200);
  assert.equal(item(e, '쿠컴버 토너 1000ml').hospital_stock, 0);
  const sum = id => e.inv.prepare('SELECT coalesce(sum(hospital_delta),0) s FROM inv_tx WHERE item_id = ? AND deleted_at IS NULL').get(id).s;
  assert.equal(sum(toner.id), before); assert.equal(sum(milk.id), 4); // 토너 기록 합 그대로, 밀크 = 4
  assert.equal((await call(e, '/report?month=2026-08')).data.spend_total, spend0);
  await call({ ...e, INV_DB: d1(e.inv) }, '/state'); assert.equal(e.inv.prepare(`SELECT count(*) n FROM inv_items WHERE name = '쿠컴버 클렌징 밀크 1000ml'`).get().n, 1);
});

test('user 12-14: unitfix1 — 모델링팩 kg→봉, 리라신 ml→개(사용 기록만 ÷500, 같은 날 재고 맞추기로 병원재고·센 날 그대로)', async () => {
  const e = env(); await call(e, '/state');
  e.inv.prepare(`INSERT INTO inv_items (name, vendor_id, category, stock_unit, order_unit, price, min_stock, hospital_stock, vendor_stock, daily_mode, sort, active, created_at, updated_at) VALUES ('리라신 밀크젤 클렌저(500ml)', 2, NULL, 'ml', 'ml', 30000, 0, 9, 0, 'usage', 99, 1, 1, 1)`).run();
  const li = item(e, '리라신 밀크젤 클렌저(500ml)');
  const ins = (date, kind, qty, h) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, daily_date, memo, created_by, created_at) VALUES (?,?,?,?,0,NULL,?,0,0,0,?,'',?,1)`).run(date, kind, li.id, qty, h, kind === 'out' ? date : null, 'u');
  ins('2026-11-02', 'adjust', 1000, 1000); ins('2026-11-02', 'out', 600, -600); ins('2026-11-03', 'out', 391, -391);
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 9 WHERE id = ?').run(li.id);
  const sum = () => e.inv.prepare('SELECT coalesce(sum(hospital_delta),0) s FROM inv_tx WHERE item_id = ? AND deleted_at IS NULL').get(li.id).s;
  const dayEnd = d => e.inv.prepare('SELECT coalesce(sum(hospital_delta),0) s FROM inv_tx WHERE item_id = ? AND deleted_at IS NULL AND date <= ?').get(li.id, d).s;
  const s0 = sum(), d2 = dayEnd('2026-11-02');
  const f = e.inv.prepare(`SELECT value FROM inv_meta WHERE key = 'fixes'`).get().value;
  e.inv.prepare(`UPDATE inv_meta SET value = ? WHERE key = 'fixes'`).run(f.replace(' unitfix1', '').replace('unitfix1', ''));
  e.inv.prepare(`DELETE FROM inv_meta WHERE key = 'lock_unitfix1'`).run();
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  const after = item(e, '리라신 밀크젤 클렌저(500ml)');
  assert.equal(after.stock_unit, '개'); assert.equal(after.hospital_stock, 9);
  assert.equal(item(e, '보관용 모델링팩').stock_unit, '봉');
  const outs = e.inv.prepare(`SELECT qty FROM inv_tx WHERE item_id = ? AND kind = 'out' ORDER BY date`).all(li.id).map(r => r.qty);
  assert.deepEqual(outs, [1.2, 0.782]);
  const r3 = v => Math.round(v * 1000) / 1000;
  assert.equal(r3(sum()), s0); assert.equal(r3(dayEnd('2026-11-02')), d2); // 병원재고·그 날 끝 재고 그대로
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  assert.deepEqual(e.inv.prepare(`SELECT qty FROM inv_tx WHERE item_id = ? AND kind = 'out' ORDER BY date`).all(li.id).map(r => r.qty), [1.2, 0.782]); // 두 번 안 함
});

test('user 11-29: 2025년 지출 합계(거래명세표, 5~12월)는 /year-total로, 없는 해는 amount null', async () => {
  const e = env(); await call(e, '/state');
  const r = (await call(e, '/year-total?year=2025')).data;
  assert.equal(r.amount, 6873694); assert.equal(r.range, '5~12월');
  assert.equal((await call(e, '/year-total?year=2026')).data.amount, null);
});

test('user 12-12: 보고서 기간 끝(to)·최근 재고조사일·마감 기록은 덧붙이기만', async () => {
  const e = env(); await call(e, '/state');
  e.inv.prepare(`INSERT INTO inv_daily_log (date, data, created_by, created_at) VALUES ('2026-11-10', '{}', 'u', 1), ('2026-11-20', '{}', 'u', 2)`).run();
  const full = (await call(e, '/report?month=2026-11')).data, part = (await call(e, '/report?month=2026-11&to=2026-11-12')).data;
  assert.equal(full.count_date, '2026-11-20'); assert.equal(part.count_date, '2026-11-10'); assert.equal(part.until, '2026-11-12');
  assert.equal((await call(e, '/report?month=2026-11&to=2026-12-01')).data.until, null); // 그 달 밖 날짜는 무시
  // 마감 기록: 두 번 저장해도 앞 기록은 남음
  await call(e, '/report-meta', 'POST', { key: 'close:2026-11', value: { figures: { spend_total: 1 } } });
  const two = await call(e, '/report-meta', 'POST', { key: 'close:2026-11', value: { figures: { spend_total: 2 } } }); assert.equal(two.status, 200, JSON.stringify(two.data));
  assert.deepEqual(two.data.value.map(c => c.figures.spend_total), [1, 2]);
  await call(e, '/report-meta', 'POST', { key: 'tasks', value: [{ id: 'a', text: '반품 확인', status: '진행 중', month: '2026-11' }] });
  const got = (await call(e, '/report-meta?keys=close:2026-11,tasks,plan:2027,nope')).data;
  assert.equal(got['close:2026-11'].length, 2); assert.equal(got.tasks[0].text, '반품 확인'); assert.equal(got['plan:2027'], null); assert.equal('nope' in got, false);
  assert.equal((await call(e, '/report-meta', 'POST', { key: 'paid:1:2026-11', value: 1 })).status, 400); // 정해진 칸만
});

test('user 12-12: /year-use 소진율 재료 — 연초 원내 재고·연간 원내 입고(입고·업체 보관에서 입고)·연간 사용(시작 재고 + 입고 − 남은 재고)', async () => {
  const e = env(); await call(e, '/state');
  const ins = (date, kind, qty, h, v = 0) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, created_at) VALUES ('${date}', '${kind}', 1005, ${qty}, ${h}, ${v}, 1)`).run();
  ins('2025-12-20', 'in', 10, 10); ins('2026-02-01', 'in', 20, 20); ins('2026-03-01', 'prepaid_in', 5, 5, -5); ins('2026-04-01', 'out', 12, -12); ins('2026-05-01', 'adjust', 3, -3); ins('2026-12-20', 'out', 4, -4);
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 16 WHERE id = 1005`).run(); // 10 + 20 + 5 − 12 − 3 − 4
  const it = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  // 2026-12-25 사용자 '사용량 = 시작 재고 + 입고 − 남은 재고': 10 + 25 − 16 = 19(재고 맞추기 −3도 줄어든 양이라 들어감), 출고 기록 합은 rec_used
  assert.deepEqual([it.opening, it.in_qty, it.used, it.rec_used], [10, 25, 19, 16]);
  const mid = (await call(e, '/year-use?year=2026&to=2026-12-12')).data.items.find(x => x.id === 1005);
  assert.equal(mid.used, 15); // 12/12 재고 20 → 10 + 25 − 20, 12/20 출고는 아직 아님
  assert.equal((await call(e, '/year-use?year=2026')).data.items.some(x => x.id === 1001), false); // 일일재고 품목만
});

test('user 12-13: /year-use 사용량 검증 — 달별 합·중복 의심·단위 확인·기간 확인을 읽기만(기록 그대로), 집계 제외 출고 건수', async () => {
  const e = env(); await call(e, '/state');
  const ins = (date, qty, h, daily = null, memo = null, item = 1005) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, daily_date, memo, created_at) VALUES (?, 'out', ?, ?, ?, 0, ?, ?, 1)`).run(date, item, qty, h, daily, memo);
  for (let d = 1; d <= 6; d++) ins(`2026-03-0${d}`, 2, -2, `2026-03-0${d}`);
  ins('2026-03-02', 2, -2, '2026-03-02'); // 같은 마감일 두 줄
  ins('2026-04-10', 3, -3, null, '간호팀'); ins('2026-04-10', 3, -3, null, '간호팀'); // 같은 날·수량·메모 출고 두 줄
  ins('2026-05-01', 4, -40); // 수량과 증감이 다름
  ins('2026-06-01', 50, -50); // 평소의 10배 넘음
  ins('2026-07-01', 1, -1, '2026-06-30'); // 기록 날짜 ≠ 마감일
  ins('2026-07-02', 9, -9, null, null, 1001); // 일일재고 품목 아님
  const before = e.inv.prepare('SELECT count(*) AS n, sum(qty) AS q FROM inv_tx').get();
  const r = (await call(e, '/year-use?year=2026')).data;
  const it = r.items.find(x => x.id === 1005);
  // 사용량은 재고 증감 기준(2026-12-25): 5/1은 수량 4가 아니라 재고가 40 줄어든 줄 → 40(단위 확인으로 따로 표시됨)
  assert.deepEqual(it.months.slice(2, 7), [14, 6, 40, 50, 1]);
  // 첫 조사(3/1) 재고가 그 전 입고(0)보다 많음 = 작년 재고(2026-12-25 사용자) → 3/1부터 센 사용량(그날 사용 포함) 14 + 6 + 40 + 50 + 1
  assert.deepEqual([it.used, it.partial, it.rec_from], [111, '2026-03-01', '2026-03-01']); assert.equal(it.rec_used, 75);
  assert.ok(!it.checks.some(c => c.kind === 'pre_neg'));
  const kinds = it.flags.map(f => f.kind).sort();
  assert.deepEqual(kinds, ['dup', 'dup', 'odd', 'period', 'unit']);
  assert.ok(it.flags.find(f => f.kind === 'dup' && f.daily && f.date === '2026-03-02' && f.n === 2));
  assert.ok(r.excluded.nondaily + r.excluded.sample >= 1);
  assert.deepEqual(e.inv.prepare('SELECT count(*) AS n, sum(qty) AS q FROM inv_tx').get(), before); // 읽기만
});

test('user 12-12: /buy-year 전년도 비교 재료 — 지난 기록을 더하고 지우면 다시 조회할 때 바뀜 · 선결제 나눠 입고는 금액 한 번 · to면 그 날까지', async () => {
  const e = env(); await call(e, '/state');
  await call(e, '/items', 'POST', { name: '비교품목', stock_unit: 'ea', price: 10000, new_vendor: { name: '비교업체', payment_method: '계좌입금', pay_timing: 'month' } });
  const put = rows => call(e, '/past-records', 'POST', { format: 'dachaeum-past-receipts', rows: rows.map(r => ({ vendor: '비교업체', item: '비교품목', qty: 1, ...r })) });
  await put([{ date: '2025-05-03', amount: 50000 }, { date: '2025-12-20', amount: 7000 }]);
  let y = (await call(e, '/buy-year?year=2025')).data.months;
  assert.equal(y[4].total, 50000); assert.equal(y[3].total, 0); assert.equal(y[11].total, 7000);
  await put([{ date: '2025-03-10', amount: 30000 }]); // 3월 추가 → 다시 조회하면 3월에 잡힘
  y = (await call(e, '/buy-year?year=2025')).data.months; assert.equal(y[2].total, 30000);
  const cut = (await call(e, '/buy-year?year=2025&to=2025-12-12')).data.months; assert.equal(cut[11].total, 0); // 12/20은 기준일 뒤
  const tx = e.inv.prepare(`SELECT id FROM inv_tx WHERE date = '2025-05-03'`).get();
  await call(e, `/tx/${tx.id}`, 'DELETE');
  assert.equal((await call(e, '/buy-year?year=2025')).data.months[4].total, 0);
  // 선결제: 결제 한 번(prepaid_buy) + 업체 보관에서 두 번 나눠 입고(0원) → 선결제 금액은 결제 한 번만
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, amount, hospital_delta, vendor_delta, created_at) VALUES ('2025-06-01', 'prepaid_buy', 1010, 300, 450000, 0, 300, 1), ('2025-06-05', 'prepaid_in', 1010, 100, 0, 100, -100, 1), ('2025-06-20', 'prepaid_in', 1010, 100, 0, 100, -100, 1)`).run();
  const jun = (await call(e, '/buy-year?year=2025')).data.months[5];
  assert.deepEqual([jun.prepaid, jun.total], [450000, 450000]);
  assert.equal((await call(e, '/buy-year?year=x')).status, 400);
});

test('user 12-15: unitfix2 — 모델링팩 봉→kg, 리라신 개→ea + ml로 남은 입고·업체 보관·주문을 500ml = 1ea로(병원재고·그 날 끝 재고 그대로)', async () => {
  const e = env(); await call(e, '/state');
  assert.equal(item(e, '보관용 모델링팩').stock_unit, 'kg'); // 새 DB도 결국 kg
  e.inv.prepare(`UPDATE inv_items SET stock_unit = '봉' WHERE name = '보관용 모델링팩'`).run();
  e.inv.prepare(`INSERT INTO inv_items (name, vendor_id, category, stock_unit, order_unit, price, min_stock, hospital_stock, vendor_stock, daily_mode, sort, active, created_at, updated_at) VALUES ('리라신 밀크젤 클렌저(500ml )', 2, NULL, '개', 'ml', 30000, 0, 9, 0, 'usage', 99, 1, 1, 1)`).run();
  const li = item(e, '리라신 밀크젤 클렌저(500ml )');
  const o = e.inv.prepare(`INSERT INTO inv_orders (item_id, ordered_at, qty, bonus_qty, amount, status) VALUES (?, '2026-12-05', 5000, 0, 195000, 'received')`).run(li.id).lastInsertRowid;
  const ins = (date, kind, qty, h, v, memo) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, amount, hospital_delta, vendor_delta, hospital_after, vendor_after, order_id, memo, created_by, created_at) VALUES (?,?,?,?,0,NULL,?,?,0,0,?,?,'u',1)`).run(date, kind, li.id, qty, h, v, kind === 'in' ? o : null, memo);
  ins('2026-12-05', 'in', 4500, 4500, 500, '주문 5000 · 도착 4500 · 업체 보관 500');
  ins('2026-12-05', 'adjust', 4491, -4491, 0, '마감 전 재고 고침 · 마감재고');
  ins('2026-12-10', 'prepaid_in', 500, 500, -500, '업체 보관에서 입고');
  ins('2026-12-10', 'out', 1, -1, 0, '');
  e.inv.prepare('UPDATE inv_items SET hospital_stock = 9 WHERE id = ?').run(li.id);
  const sum = d => e.inv.prepare('SELECT coalesce(sum(hospital_delta),0) s FROM inv_tx WHERE item_id = ? AND deleted_at IS NULL AND date <= ?').get(li.id, d).s;
  const d5 = sum('2026-12-05'), d10 = sum('2026-12-31');
  const f = e.inv.prepare(`SELECT value FROM inv_meta WHERE key = 'fixes'`).get().value;
  e.inv.prepare(`UPDATE inv_meta SET value = ? WHERE key = 'fixes'`).run(f.replace(' unitfix2', '').replace('unitfix2', ''));
  e.inv.prepare(`DELETE FROM inv_meta WHERE key = 'lock_unitfix2'`).run();
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  const after = item(e, '리라신 밀크젤 클렌저(500ml )');
  assert.equal(after.stock_unit, 'ea'); assert.equal(after.hospital_stock, 9); assert.equal(after.vendor_stock, 0);
  assert.equal(item(e, '보관용 모델링팩').stock_unit, 'kg');
  const rows = e.inv.prepare(`SELECT kind, qty, vendor_delta FROM inv_tx WHERE item_id = ? AND kind IN ('in','prepaid_in') ORDER BY date`).all(li.id);
  assert.deepEqual(rows.map(r => [r.kind, r.qty, r.vendor_delta]), [['in', 9, 1], ['prepaid_in', 1, -1]]);
  assert.equal(e.inv.prepare('SELECT qty FROM inv_orders WHERE id = ?').get(o).qty, 10);
  const r3 = v => Math.round(v * 1000) / 1000;
  assert.equal(r3(sum('2026-12-05')), d5); assert.equal(r3(sum('2026-12-31')), d10); // 그 날 끝·지금 병원재고 그대로
  const rep = (await call(e, '/report?month=2026-12')).data;
  const lines = rep.payments.flatMap(p => p.lines || []).filter(l => /리라신/.test(l.item));
  assert.deepEqual(lines.map(l => [l.qty, l.unit]), [[9, 'ea'], [1, 'ea']]);
  await call({ ...e, INV_DB: d1(e.inv) }, '/state');
  assert.equal(e.inv.prepare(`SELECT qty FROM inv_tx WHERE item_id = ? AND kind = 'in'`).get(li.id).qty, 9); // 두 번 안 함
});

test('user 12-23 → 12-25 문서 7번: /year-use 하루 평균 분모 = 최초 기록 달 1일 ~ 집계 마감일의 진료일(일요일·공휴일·병원휴무 제외)', async () => {
  const e = env(); await call(e, '/state');
  const ins = (date, kind, qty, h) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, created_at) VALUES ('${date}', '${kind}', 1005, ${qty}, ${h}, 0, 1)`).run();
  ins('2026-06-01', 'in', 50, 50); ins('2026-06-05', 'out', 10, -10);
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 40 WHERE id = 1005`).run();
  e.inv.prepare(`INSERT INTO inv_daily (date, patients) VALUES ('2026-06-13', 5)`).run(); // 마지막 재고조사일
  e.inv.prepare(`INSERT INTO staff_day_status (work_date, status) VALUES ('2026-06-10', 'clinic_off')`).run();
  const d = (await call(e, '/year-use?year=2026&to=2026-12-23')).data;
  const it = d.items.find(x => x.id === 1005);
  assert.equal(d.rec_to, '2026-06-13');
  assert.equal(it.rec_from, '2026-06-01');
  assert.equal(it.mode, 'new'); // 그 해 장부가 0에서 시작 → 새 품목, 기초 0 확인
  assert.equal(it.clinic_days, 165); // 6/1~12/23 진료일(빨간 날·병원휴무 6/10 뺌) — 집계 마감일까지
});

test('user 12-25: 사용량 = 시작 재고 + 입고 − 끝 재고 · 그 전 기록이 없어 시작 재고가 0보다 적으면 첫 재고조사일부터 · 안 적은 날 쓴 양도 들어감', async () => {
  const e = env(); await call(e, '/state');
  const ins = (date, kind, qty, h, daily = null) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, daily_date, created_at) VALUES (?, ?, 1005, ?, ?, 0, ?, 1)`).run(date, kind, qty, h, daily);
  // 3종 시트팩처럼: 6/1 첫 실사 전 장부가 −527(그 전 사용이 기록에 없음) → 6/1 실사 재고 차이 +572 · 사용 3 → 42,
  // 6/2 입고 100, 사용은 6/2·6/20 두 번만 적음, 6/30 실사 60(적지 않은 사용 = 재고 차이), 7/2 입고 300, 7/31 실사 250
  ins('2026-06-01', 'adjust', 572, 572, '2026-06-01'); ins('2026-06-01', 'out', 3, -3, '2026-06-01');
  ins('2026-06-02', 'in', 100, 100); ins('2026-06-02', 'out', 5, -5, '2026-06-02'); ins('2026-06-20', 'out', 6, -6, '2026-06-20');
  ins('2026-06-30', 'adjust', 71, -71, '2026-06-30'); // 131 − 71 = 60
  ins('2026-07-02', 'prepaid_in', 300, 300); ins('2026-07-31', 'adjust', 110, -110, '2026-07-31'); // 360 → 250
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 250 WHERE id = 1005`).run();
  const y = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  // 6/1 실사 뒤 42 + 입고 400 − 250 + 그날 적은 사용 3 = 195 (적은 사용만 더하면 14)
  assert.equal(y.since, '2026-06-01');
  assert.deepEqual([y.used, y.partial, y.est], [195, '2026-06-01', false]); // 6/1 재고 42가 그 전 입고(0)보다 많음 = 작년 재고 → 6/1부터(2026-12-25 사용자 '작년에 사 둔 걸로 계속 썼을 것')
  assert.equal(y.rec_used, 14);
  assert.ok(!y.checks.some(c => c.kind === 'pre_neg'));
  const jun = (await call(e, '/report?month=2026-06')).data.usage.find(u => u.id === 1005);
  const jul = (await call(e, '/report?month=2026-07')).data.usage.find(u => u.id === 1005);
  assert.deepEqual([jun.used, jun.since, jul.used, jul.since], [42 + 100 - 60 + 3, '2026-06-01', 60 + 300 - 250, null]);
  assert.equal(y.months[5] + y.months[6], 42 + 400 - 250 + 3); // 달별(월말 기준)은 그대로
  // 1월 재고를 알면(장부가 0 이상) 처음부터: 1/1 재고 20을 맞추면 20 + 400 − 250
  ins('2025-12-31', 'adjust', 547, 547); // −527 → 20
  e.inv.prepare(`UPDATE inv_tx SET hospital_delta = 25, qty = 25 WHERE item_id = 1005 AND date = '2026-06-01' AND kind = 'adjust'`).run(); // 6/1 실사 차이도 그만큼 줄어듦
  const y2 = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  assert.deepEqual([y2.since, y2.opening, y2.used], [null, 20, 20 + 400 - 250]);
});

test('user 12-25 문서 연말 집계: 첫 해 = 기초 0 + 첫 조사까지 입고(지난 기록 포함) − 첫 조사 재고, 이후는 수불 · 같은 거래 지난 기록은 한 번 · 2027년은 12/31 재고 자동 이월(반복해도 같음) · 기록·재고 그대로', async () => {
  const e = env(); await call(e, '/state');
  const ins = (date, kind, qty, h, daily = null, memo = null, cancelled = null) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, daily_date, memo, cancelled_at, created_at) VALUES (?, ?, 1005, ?, ?, 0, ?, ?, ?, 1)`).run(date, kind, qty, h, daily, memo, cancelled);
  const past = '지난 기록 · 병원재고 추가 안 함';
  ins('2026-01-05', 'in', 100, 0, null, past); ins('2026-04-24', 'in', 100, 0, null, past); ins('2026-05-18', 'in', 100, 0, null, past);
  ins('2026-03-03', 'in', 50, 0, null, past, 1); // 취소한 지난 기록은 안 셈
  ins('2026-06-01', 'adjust', 545, 545, '2026-06-01'); // 첫 재고조사: 장부 −500 → 45
  ins('2026-07-02', 'prepaid_in', 500, 500); ins('2026-07-02', 'in', 500, 0, null, past); // 같은 거래가 지난 기록으로도 있음 → 한 번만
  ins('2026-08-01', 'adjust', 425, -425, '2026-08-01'); // 545 → 120
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 120 WHERE id = 1005`).run();
  const before = e.inv.prepare('SELECT count(*) AS n, sum(hospital_delta) AS h FROM inv_tx').get();
  // 날짜·수량만 같고 같은 거래명세서로 확인되지 않으면 → 합치지도 빼지도 않고 확정 안 함('—')
  const u = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  assert.deepEqual([u.used, u.est, u.burn], [null, false, null]);
  assert.ok(u.checks.some(c => c.kind === 'dup_unsure' && c.date === '2026-07-02'));
  // 같은 거래명세서에 걸려 있으면 같은 거래로 확인 → 한 번만
  const ids = e.inv.prepare(`SELECT id FROM inv_tx WHERE item_id = 1005 AND date = '2026-07-02'`).all().map(r => r.id);
  for (const id of ids) e.inv.prepare('INSERT INTO inv_invoice_links (invoice_id, tx_id) VALUES (77, ?)').run(id);
  const y = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  assert.deepEqual([y.mode, y.est, y.since, y.count, y.pre, y.post], ['first', true, '2026-06-01', 45, 300 - 45, 45 + 500 - 120]);
  assert.deepEqual([y.used, y.in_qty, y.past_in, y.real_in, y.opening, y.burn], [680, 800, 300, 500, 0, 85]);
  assert.deepEqual(y.merged, [{ date: '2026-07-02', qty: 500 }]); assert.equal(y.checks.length, 0);
  assert.equal(y.rec_from, '2026-01-01'); // 최초 기록 달(지난 기록 1/5) 1일부터
  const jun = (await call(e, '/report?month=2026-06')).data.usage.find(u => u.id === 1005); // 월말 계산은 그대로(지난 기록 안 셈)
  assert.equal(jun?.used ?? 0, 0); // 사용량 0이면 월말 줄 없음
  // 2027년: 2026-12-31 재고 120이 기초로 이월, 사용 20 → 20 · 두 번 불러도 같음
  ins('2027-01-10', 'out', 20, -20, '2027-01-10'); e.inv.prepare(`UPDATE inv_items SET hospital_stock = 100 WHERE id = 1005`).run();
  for (let k = 0; k < 2; k++) {
    const z = (await call(e, '/year-use?year=2027&to=2027-01-31')).data.items.find(x => x.id === 1005);
    assert.deepEqual([z.mode, z.est, z.opening, z.in_qty, z.used, z.rec_from], ['carry', false, 120, 0, 20, '2027-01-01']);
  }
  const y2 = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  assert.equal(y2.used, 680); // 2027년 기록은 2026년에 안 들어감
  // 2027년에 처음 기록된 품목인데 장부가 0에서 시작하지 않음(기초 재고 확인 안 됨) → 2026년 0 가정을 재사용하지 않고 '—'
  const other = e.inv.prepare(`SELECT id FROM inv_items WHERE daily_mode IS NOT NULL AND (price IS NULL OR price <> 0) AND id <> 1005 AND id NOT IN (SELECT item_id FROM inv_tx) LIMIT 1`).get().id;
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 30 WHERE id = ?`).run(other);
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, daily_date, created_at) VALUES ('2027-01-05', 'out', ?, 5, -5, 0, '2027-01-05', 1)`).run(other);
  const o = (await call(e, '/year-use?year=2027&to=2027-01-31')).data.items.find(x => x.id === other);
  assert.deepEqual([o.mode, o.used, o.est, o.burn], ['none', null, false, null]);
  assert.ok(o.checks.some(c => c.kind === 'no_opening'));
  e.inv.prepare(`DELETE FROM inv_tx WHERE item_id = ? AND date = '2027-01-05'`).run(other); e.inv.prepare(`UPDATE inv_items SET hospital_stock = 0 WHERE id = ?`).run(other);
  const now = e.inv.prepare('SELECT count(*) AS n, sum(hospital_delta) AS h FROM inv_tx').get();
  assert.deepEqual([now.n, now.h], [before.n + 1, before.h - 20]); // 읽기만(더한 건 테스트의 2027 출고 한 줄뿐)
});
test('user 12-25 가: 모델링팩 사용 인원 합(적은 날만) — 월말 usage.people · 연말 people, 다른 품목엔 없음 · 재고 그대로', async () => {
  const e = env(); await call(e, '/state');
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, created_at) VALUES ('2026-11-01', 'in', 1011, 10, 10, 0, 1)`).run();
  const day = (date, n) => e.inv.prepare(`INSERT INTO inv_daily (date, patients, extra) VALUES (?, 10, ?)`).run(date, JSON.stringify({ modeling_people: n }));
  day('2026-11-03', 5); day('2026-11-04', 6); day('2026-11-05', null);
  e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, hospital_delta, vendor_delta, daily_date, created_at) VALUES ('2026-11-04', 'out', 1011, 1, -1, 0, '2026-11-04', 1)`).run();
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 9 WHERE id = 1011`).run();
  const before = e.inv.prepare('SELECT hospital_stock AS h FROM inv_items WHERE id = 1011').get().h;
  const r = (await call(e, '/report?month=2026-11')).data;
  const mo = r.usage.find(u => u.id === 1011);
  assert.equal(mo.people, 11); assert.ok(r.usage.filter(u => u.id !== 1011).every(u => !('people' in u)));
  const oct = (await call(e, '/report?month=2026-10')).data.usage.find(u => u.id === 1011);
  if (oct) assert.equal(oct.people, null);
  const y = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1011);
  assert.ok(y.people == null || y.people === 11);
  assert.equal(e.inv.prepare('SELECT hospital_stock AS h FROM inv_items WHERE id = 1011').get().h, before);
});
test('user 12-25 가: 첫 해는 전년도 12월 입고(지난 기록)를 1/1 재고로 — 첫 조사 이전이 음수였던 품목도 숫자로 · 다른 해·12월 아닌 달은 안 셈 · 기록 그대로', async () => {
  const e = env(); await call(e, '/state');
  const ins = (date, kind, qty, h, bonus = 0, daily = null, memo = null) => e.inv.prepare(`INSERT INTO inv_tx (date, kind, item_id, qty, bonus_qty, hospital_delta, vendor_delta, daily_date, memo, created_at) VALUES (?, ?, 1005, ?, ?, ?, 0, ?, ?, 1)`).run(date, kind, qty, bonus, h, daily, memo);
  ins('2025-11-20', 'in', 30, 0, 0, null, '지난 기록 · 병원재고 추가 안 함'); // 12월 아님 → 안 셈
  ins('2025-12-04', 'in', 50, 0, 50, null, '지난 기록 · 병원재고 추가 안 함'); // 10박스 + 증정 10박스
  ins('2026-06-01', 'out', 1, -1, 0, '2026-06-01'); // 첫 재고조사 6/1: 사용 1 · 마감재고 39(장부 1/1 = 40, 그 전 입고 기록 없음)
  ins('2026-09-01', 'in', 25, 25); ins('2026-10-01', 'out', 64, -64, 0, '2026-10-01');
  e.inv.prepare(`UPDATE inv_items SET hospital_stock = 0 WHERE id = 1005`).run();
  const before = e.inv.prepare('SELECT count(*) AS n, sum(hospital_delta) AS h FROM inv_tx').get();
  const y = (await call(e, '/year-use?year=2026')).data.items.find(x => x.id === 1005);
  assert.deepEqual([y.mode, y.opening, y.count, y.pre, y.post, y.used, y.partial], ['first', 100, 39, 61, 64, 125, null]);
  assert.ok(!y.checks.some(c => c.kind === 'pre_neg'));
  const now = e.inv.prepare('SELECT count(*) AS n, sum(hospital_delta) AS h FROM inv_tx').get();
  assert.deepEqual([now.n, now.h], [before.n, before.h]);
});

// 2026-12-31 사용자: 피부관리 인원 = 평소 직원 성과·예약표 관리 수 + 팀장이 근무하지 않은 날(상담·휴무·연차 등)의 재고체크 총 피부관리 인원
test('user 1-02: /report care_patients — 팀장 근무일은 예약표, 예약표가 비면 재고체크 · 팀장 휴무·연차·상담·기타는 재고체크, 휴무일은 빼고 기록은 그대로', async () => {
  const e = env(); await call(e, '/state');
  const att = (d, a, et = null, mg = null, id = 1) => e.inv.prepare(`INSERT INTO staff_attendance (staff_id, work_date, attendance, etc_type, managed_count) VALUES (?, ?, ?, ?, ?)`).run(id, d, a, et, mg);
  const day = (d, n) => e.inv.prepare(`INSERT INTO inv_daily (date, patients) VALUES (?, ?)`).run(d, n);
  const book = (d, list) => list.forEach(([staff, kind = 'book', cancelled = 0], i) => e.inv.prepare(`INSERT INTO staff_book (date, kind, time, customer, staff_id, cancelled) VALUES (?, ?, '10:00', ?, ?, ?)`).run(d, kind, `가짜${i}`, staff, cancelled));
  const want = {}; // 날짜마다 세야 하는 인원(손으로 셈)
  // ── 팀장 근무일: 예약표 기준 ──
  att('2026-11-02', '정상근무', null, 2); att('2026-11-02', '정상근무', null, 1, 2); day('2026-11-02', 3);
  book('2026-11-02', [[1], [1, 'day_book'], [2, 'day_care'], [null], [2, 'book', 1]]); want['2026-11-02'] = 4; // 담당을 안 고른 1줄도 셈, 취소 1줄은 뺌(성과는 3)
  att('2026-11-03', '정상근무', null, null); book('2026-11-03', [[null], [null], [null]]); want['2026-11-03'] = 3; // 예약표만 넣고 담당을 하나도 안 고른 날(성과 미작성일)
  att('2026-11-04', '정상근무', null, 6); day('2026-11-04', 6); want['2026-11-04'] = 6;       // 예약표가 없던 날 = 성과에 적은 수 그대로
  att('2026-11-05', '정상근무', null, null); day('2026-11-05', 9); want['2026-11-05'] = 9;    // 예약표·성과 모두 빈 날 = 재고체크
  att('2026-11-06', '기타', 'time', null); book('2026-11-06', [[1], [1]]); want['2026-11-06'] = 2; // 출퇴근 기타 + 예약표 있음
  att('2026-11-07', '기타', 'time', null); day('2026-11-07', 7); want['2026-11-07'] = 7;      // 출퇴근 기타 + 예약표 없음 = 재고체크
  att('2026-11-09', '정상근무', null, 8); day('2026-11-09', 8); book('2026-11-09', [[null, 'day_care']]); want['2026-11-09'] = 8; // 신환 1줄만 더한 날 — 적어 둔 8명이 1명으로 줄지 않음
  att('2026-11-21', '정상근무', null, 12); day('2026-11-21', 12); book('2026-11-21', [[1], [1]]); want['2026-11-21'] = 2; // 담당을 고른 날은 예약표가 기준(성과는 아직 안 맞춰진 예전 값)
  // ── 팀장이 근무하지 않은 날: 재고체크 총 피부관리 인원 ──
  att('2026-11-10', '상담'); day('2026-11-10', 8); book('2026-11-10', [[1], [1]]); want['2026-11-10'] = 8; // 예약표 2줄과 더하지 않음
  att('2026-11-11', '휴무'); day('2026-11-11', 5); want['2026-11-11'] = 5;
  att('2026-11-12', '연차'); day('2026-11-12', 6); want['2026-11-12'] = 6;
  att('2026-11-13', '미기록'); day('2026-11-13', 3); want['2026-11-13'] = 3;
  att('2026-11-14', '기타', 'unpaid'); day('2026-11-14', 4); want['2026-11-14'] = 4;          // 무급 기타 — 예전엔 성과표에도 재고체크에도 안 잡혀 빠졌음
  day('2026-11-16', 2); want['2026-11-16'] = 2;                                                // 팀장 근태 미입력
  att('2026-11-17', '상담'); book('2026-11-17', [[1], [null]]); want['2026-11-17'] = 2;       // 재고체크를 안 적은 날은 예약표(0명으로 빠지지 않게)
  att('2026-11-18', '연차'); day('2026-11-18', 0);                                            // 0명은 날로 안 셈
  // ── 병원 휴무일은 안 셈 ──
  day('2026-11-08', 2);                                                                        // 일요일
  att('2026-11-19', '병원휴무'); day('2026-11-19', 1);
  e.inv.prepare(`INSERT INTO staff_day_status (work_date, status) VALUES ('2026-11-20', 'clinic_off')`).run(); att('2026-11-20', '휴무'); day('2026-11-20', 7);
  const sum = (to) => Object.entries(want).filter(([d]) => d <= to).reduce((s, [, n]) => s + n, 0), cnt = (to) => Object.keys(want).filter(d => d <= to).length;
  const snap = () => JSON.stringify([e.inv.prepare('SELECT * FROM inv_daily ORDER BY date').all(), e.inv.prepare('SELECT * FROM staff_attendance ORDER BY id').all(), e.inv.prepare('SELECT * FROM staff_book ORDER BY id').all()]);
  const before = snap();
  const r = (await call(e, '/report?month=2026-11')).data;
  assert.deepEqual([r.care_patients, r.care_days], [sum('2026-11-31'), cnt('2026-11-31')]);
  for (const d of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21']) { // 날짜마다 하나씩 늘려 가며
    const m = (await call(e, `/report?month=2026-11&to=${d}`)).data;
    assert.deepEqual([d, m.care_patients, m.care_days], [d, sum(d), cnt(d)]);
  }
  assert.equal(snap(), before); // 읽기만
  assert.equal((await call(e, '/report?month=2026-10')).data.care_patients, 0);
});

// 2026-12-31 사용자: 마스크 행사가 + 10+3처럼 덤은 받을 때 명세서 사진과 함께 수량·단위를 직접(결제 그대로)
test('user 12-31: 주문 받기의 프로모션·서비스 — 병원재고 + 따로 한 줄(0원), 주문 남은 수량·결제는 그대로 · 나눠 받기도 그대로', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '일회용해면');
  const opts = (await call(e, '/options', 'POST', { item_id: it.id, label: '15', qty: 15, amount: 300000 })).data.items.find(i => i.id === it.id).options;
  const op = opts.find(o => o.qty === 15 && o.amount === 300000);
  assert.equal((await call(e, '/orders', 'POST', { item_id: it.id, option_id: op.id, count: 1, date: '2026-12-29' })).status, 200);
  const ord = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
  const h0 = item(e, '일회용해면').hospital_stock;
  assert.equal((await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 10, promo_qty: -1, date: '2026-12-30' })).status, 400);
  const rc = await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 10, promo_qty: 3, date: '2026-12-30' });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.equal(rc.data.left, 5);                                   // 주문 15 중 10만 받음 — 프로모션 3은 안 셈
  assert.equal(item(e, '일회용해면').hospital_stock, h0 + 13);
  const rows = e.inv.prepare(`SELECT qty, bonus_qty, amount, hospital_delta, hospital_after, order_id, memo FROM inv_tx WHERE item_id = ? AND kind = 'in' ORDER BY id`).all(it.id);
  const last2 = rows.slice(-2);
  assert.deepEqual([last2[0].qty, last2[0].amount, last2[0].hospital_delta, last2[0].order_id], [10, 300000, 10, ord.id]);
  assert.deepEqual([last2[1].qty, last2[1].bonus_qty, last2[1].amount, last2[1].hospital_delta, last2[1].hospital_after, last2[1].order_id], [0, 3, 0, 3, h0 + 13, null]);
  assert.match(last2[1].memo, /^프로모션·서비스/);
  assert.equal(rc.data.tx_id, e.inv.prepare(`SELECT max(id) AS id FROM inv_tx WHERE order_id = ?`).get(ord.id).id); // 명세서 사진은 주문 줄에(같은 날·업체 묶음)
  const rest = await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 5, date: '2026-12-31' }); // 나머지 5 — 결제는 처음 한 번만
  assert.equal(rest.data.left, 0);
  assert.equal(e.inv.prepare(`SELECT amount FROM inv_tx WHERE order_id = ? ORDER BY id DESC`).get(ord.id).amount, 0);
  assert.equal(e.inv.prepare(`SELECT status FROM inv_orders WHERE id = ?`).get(ord.id).status, 'received');
  assert.equal(item(e, '일회용해면').hospital_stock, h0 + 18);
});

test('user 12-31: 명세서 올릴 때 프로모션·서비스 나중에 적기 — 0원 입고 한 줄, 고치면 증정 수량만 바뀌고(유상 0 그대로) 지우면 되돌림, 사진은 같은 명세서', async () => {
  const e = env(); await call(e, '/state');
  const it = item(e, '일회용해면');
  const opts = (await call(e, '/options', 'POST', { item_id: it.id, label: '15', qty: 15, amount: 300000 })).data.items.find(i => i.id === it.id).options;
  const op = opts.find(o => o.qty === 15 && o.amount === 300000);
  await call(e, '/orders', 'POST', { item_id: it.id, option_id: op.id, count: 1, date: '2026-12-29' });
  const ord = (await call(e, '/state')).data.orders.find(o => o.item_id === it.id);
  const rc = await call(e, '/receive', 'POST', { order_id: ord.id, actual_qty: 15, date: '2026-12-30' }); // 입고확정 먼저(프로모션 모름)
  const h0 = item(e, '일회용해면').hospital_stock;
  // 나중에 명세서 창에서: 주문 없는 받기 길 — 산 0 + 증정 3, 결제 0원
  const pr = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 3, bonus_qty: 3, amount: 0, date: '2026-12-30', memo: '프로모션·서비스 · 15' });
  assert.equal(pr.status, 200, JSON.stringify(pr.data));
  const row = () => e.inv.prepare(`SELECT qty, bonus_qty, amount, hospital_delta, deleted_at FROM inv_tx WHERE id = ?`).get(pr.data.tx_id);
  assert.deepEqual([row().qty, row().bonus_qty, row().amount, row().hospital_delta], [0, 3, 0, 3]);
  assert.equal(item(e, '일회용해면').hospital_stock, h0 + 3);
  assert.equal(e.inv.prepare(`SELECT status FROM inv_orders WHERE id = ?`).get(ord.id).status, 'received'); // 주문은 그대로
  // 같은 날·같은 업체라 주문 줄 사진에 걸 수 있음
  const inv = e.inv.prepare(`INSERT INTO inv_invoices (object_key, mime, size, created_at) VALUES ('k', 'image/png', 1, 0)`).run().lastInsertRowid;
  e.inv.prepare(`INSERT INTO inv_invoice_links (invoice_id, tx_id) VALUES (?, ?)`).run(inv, rc.data.tx_id);
  assert.equal((await call(e, `/invoices/${inv}/links`, 'POST', { tx_ids: [pr.data.tx_id] })).status, 200);
  assert.equal(e.inv.prepare(`SELECT count(*) AS n FROM inv_invoice_links WHERE tx_id = ?`).get(pr.data.tx_id).n, 1);
  // 3 → 2(줄이기)·4(늘리기): 증정 수량만 바뀌고 유상 0·결제 0 그대로
  assert.equal((await call(e, `/tx/${pr.data.tx_id}`, 'PATCH', { actual_qty: 2 })).status, 200);
  assert.deepEqual([row().qty, row().bonus_qty, row().amount, row().hospital_delta], [0, 2, 0, 2]);
  assert.equal((await call(e, `/tx/${pr.data.tx_id}`, 'PATCH', { actual_qty: 4 })).status, 200);
  assert.deepEqual([row().qty, row().bonus_qty, row().amount, row().hospital_delta], [0, 4, 0, 4]);
  assert.equal(item(e, '일회용해면').hospital_stock, h0 + 4);
  // 유상 줄은 예전 그대로(증정보다 적게 못 고침 규칙도 그대로)
  const paid = await call(e, '/receive', 'POST', { item_id: it.id, actual_qty: 12, bonus_qty: 2, amount: 0, date: '2026-12-30' });
  assert.equal((await call(e, `/tx/${paid.data.tx_id}`, 'PATCH', { actual_qty: 1 })).status, 400);
  assert.equal((await call(e, `/tx/${paid.data.tx_id}`, 'PATCH', { actual_qty: 14 })).status, 200);
  assert.deepEqual(['qty', 'bonus_qty'].map(k => e.inv.prepare(`SELECT ${k} AS v FROM inv_tx WHERE id = ?`).get(paid.data.tx_id).v), [12, 2]);
  // 비우면 지움 → 병원재고 되돌림
  assert.equal((await call(e, `/tx/${pr.data.tx_id}`, 'DELETE')).status, 200);
  assert.ok(row().deleted_at);
  assert.equal(item(e, '일회용해면').hospital_stock, h0 + 14);
});
