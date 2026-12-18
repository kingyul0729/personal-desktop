import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { handleApi } from '../worker/index.js';

function d1(s) { return { prepare(q) { const st = s.prepare(q); let a = []; return { bind(...x) { a = x; return this; }, async all() { return { results: st.all(...a) }; }, async first() { return st.get(...a) ?? null; }, async run() { const r = st.run(...a); return { meta: { changes: r.changes } }; } }; }, async exec(q) { s.exec(q); } }; }
const env = () => ({ INV_DB: d1(new DatabaseSync(':memory:')), DB: d1(new DatabaseSync(':memory:')) });
const h = () => new Headers({ Origin: 'https://site.test', 'oai-authenticated-user-id': 'u1', 'oai-authenticated-user-email': 'u1@site.test', 'Content-Type': 'application/json' });
const call = async (e, method = 'GET', body) => { const r = await handleApi(new Request('https://site.test/api/unit-prices?kind=pairs', { method, headers: h(), body: body ? JSON.stringify(body) : undefined }), e); return { status: r.status, data: await r.json() }; };

const load = async () => {
  const out = await build({ entryPoints: ['src/app/costPairs.ts'], bundle: true, format: 'esm', write: false, platform: 'neutral' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};

const data = {
  programs: [
    { key: 'lentigo', label: '흑자 집중 치료', cat: '색소', find: '흑자 제거' },
    { key: 'st1', label: '스페셜 토닝 1', cat: '색소', find: '스페셜 토닝 01' },
    { key: 'st3', label: '스페셜 토닝 3', cat: '색소', find: '스페셜 토닝 03' },
    { key: 'dual', label: '듀얼 토닝', cat: '색소', find: '듀얼 토닝' },
    { key: 'triple', label: '트리플 토닝', cat: '색소', find: '트리플 토닝' },
    { key: 'hilo', label: '힐로웨이브', cat: '스킨부스터', find: '힐로웨이브' },
    { key: 'revive', label: '벨로테로 리바이브', cat: '스킨부스터', find: '리바이브' },
    { key: 'rituo', label: '리투오', cat: '스킨부스터', find: '리투오' },
  ],
  combos: [
    { keys: ['lentigo', 'st3'] }, { keys: ['st1', 'st3'] }, { keys: ['st3', 'dual'] }, { keys: ['st3', 'triple'] }, { keys: ['dual', 'triple'] },
    { keys: ['hilo', 'revive'] }, { keys: ['revive', 'rituo'] }, { keys: ['hilo', 'rituo'] }, { keys: ['hilo', 'revive', 'rituo'], label: '스킨부스터 3종 비교' },
  ],
  sheets: [
    { folder: '색소', sheet: '스페셜 토닝 03', keys: ['st3'] },
    { folder: '색소', sheet: '스페셜 토닝 01', keys: ['st1'] },
    { folder: '색소', sheet: '듀얼 · 트리플 토닝', keys: ['dual', 'triple'] },
    { folder: '스킨부스터', sheet: '스킨부스터', keys: ['hilo', 'revive', 'rituo'] },
  ],
};

test('user 12-19: 비용 비교 조합 파일 — 통째로 바뀌고, 없는 프로그램·빈 칸·틀린 파일은 거절', async () => {
  const e = env();
  assert.deepEqual((await call(e)).data.data, { programs: [], combos: [], sheets: [] });
  const ok = await call(e, 'POST', { format: 'dachaeum-compare-pairs', ...data });
  assert.equal(ok.status, 200);
  assert.deepEqual((await call(e)).data.data, data);
  assert.equal((await call(e, 'POST', { format: 'x', ...data })).status, 400);
  assert.equal((await call(e, 'POST', { format: 'dachaeum-compare-pairs', ...data, combos: [{ keys: ['st3', 'nope'] }] })).status, 400); // 없는 프로그램
  assert.equal((await call(e, 'POST', { format: 'dachaeum-compare-pairs', ...data, combos: [{ keys: ['st3'] }] })).status, 400); // 하나뿐
  assert.equal((await call(e, 'POST', { format: 'dachaeum-compare-pairs', ...data, sheets: [{ folder: '색소', sheet: '', keys: ['st3'] }] })).status, 400);
  assert.equal((await call(e)).data.data.combos.length, 9);
});

test('user 12-19: 길게 누른 장의 창 — 한 프로그램 장은 위 이름 한 번 + 상대 이름 4개, 3종 장은 조합 전체 이름', async () => {
  const { costMenu } = await load();
  const st3 = costMenu(data, '색소', '스페셜 토닝 3'); // '03' = '3'
  assert.equal(st3.title, '스페셜 토닝 3');
  assert.deepEqual(st3.rows.map(r => r.text), ['흑자 집중 치료', '스페셜 토닝 1', '듀얼 토닝', '트리플 토닝']);
  assert.deepEqual(st3.rows[0].members.map(m => m.key), ['lentigo', 'st3']); // 비교 화면 왼쪽·오른쪽은 조합 순서대로
  const st1 = costMenu(data, '색소', '스페셜 토닝 01');
  assert.equal(st1.rows.length, 1); // 하나면 바로 이동
  const sb = costMenu(data, '스킨부스터', '스킨부스터');
  assert.equal(sb.title, null);
  assert.deepEqual(sb.rows.map(r => r.text), ['힐로웨이브 ↔ 벨로테로 리바이브', '벨로테로 리바이브 ↔ 리투오', '힐로웨이브 ↔ 리투오', '스킨부스터 3종 비교']);
  assert.equal(sb.rows[3].members.length, 3);
  const dt = costMenu(data, '색소', '듀얼 · 트리플 토닝');
  assert.deepEqual(dt.rows.map(r => r.text), ['스페셜 토닝 3 ↔ 듀얼 토닝', '스페셜 토닝 3 ↔ 트리플 토닝', '듀얼 토닝 ↔ 트리플 토닝']);
  assert.equal(costMenu(data, '홍조', '스페셜 토닝 03').rows.length, 0); // 다른 탭은 아님
});

test('user 12-19: 등록 프로그램 찾기 — 정확히 같은 이름 → 원장님 → 짧은 이름, -낱말은 뺌', async () => {
  const { pickProgram, docHint } = await load();
  const tone = [{ id: '1', name: '스페셜 토닝 03 추가 관리(1개)' }, { id: '2', name: '스페셜 토닝 03' }, { id: '3', name: '스페셜 토닝 01' }];
  assert.equal(pickProgram(tone, '스페셜 토닝 03')?.id, '2');
  assert.equal(pickProgram(tone, '스페셜 토닝 1')?.id, '3');
  const lift = [{ id: 'a', name: '올리지오 600샷 (대표 원장님)' }, { id: 'b', name: '올리지오 300샷 (부원장님)' }, { id: 'c', name: '세르프 300샷 (대표 원장님)' }];
  assert.equal(pickProgram(lift, '올리지오', '부원장')?.id, 'b');
  assert.equal(pickProgram(lift, '올리지오', '대표')?.id, 'a');
  assert.equal(docHint('올리지오 리프팅 (부원장님)'), '부원장');
  assert.equal(docHint('스페셜 토닝 03'), null);
  const tox = [{ id: 'x', name: '스킨보톡스' }, { id: 'y', name: '사각턱 보톡스 뉴럭스(국산)' }];
  assert.equal(pickProgram(tox, '보톡스 -스킨')?.id, 'y');
  assert.equal(pickProgram(tox, '스킨보톡스')?.id, 'x');
  assert.equal(pickProgram(tox, '없는 이름'), undefined);
});

test('user 12-19: 만들어 둔 비교 그림 — 조합에 그림 이름·이름표가 남고, 창 줄에도 실림', async () => {
  const e = env();
  const withPics = { ...data, combos: data.combos.map((c, i) => i === 0 ? { ...c, images: [{ name: '흑자 ↔ 스페셜 토닝 3', label: '흑자 제거' }, { name: '흑자 ↔ 스페셜 토닝 3 · CO₂ 제거', label: '흑자 + CO₂ 제거' }] } : c) };
  assert.equal((await call(e, 'POST', { format: 'dachaeum-compare-pairs', ...withPics })).status, 200);
  const got = (await call(e)).data.data;
  assert.deepEqual(got.combos[0].images, withPics.combos[0].images);
  assert.equal(got.combos[1].images, undefined);
  assert.equal((await call(e, 'POST', { format: 'dachaeum-compare-pairs', ...data, combos: [{ keys: ['st1', 'st3'], images: [{ name: '' }] }] })).status, 400);
  const { costMenu } = await load();
  const row = costMenu(got, '색소', '스페셜 토닝 03').rows.find(r => r.text === '흑자 집중 치료');
  assert.equal(row.images.length, 2);
});
