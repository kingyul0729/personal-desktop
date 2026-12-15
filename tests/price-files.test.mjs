import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import worker, { handleApi, imageType } from '../worker/index.js';
import { initialPriceFiles } from '../src/app/priceFiles.ts';
import { imageDimensions } from './image-dimensions.mjs';

function environment() {
  const sqlite = new DatabaseSync(':memory:');
  const migrations = new URL('../drizzle/', import.meta.url);
  for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  const objects = new Map();
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind(...values) { return {
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values) }; },
        async run() { const result = statement.run(...values); return { meta: { changes: result.changes } }; },
      }; } };
    },
    async batch(statements) { sqlite.exec('BEGIN'); try { const result = []; for (const statement of statements) result.push(await statement.run()); sqlite.exec('COMMIT'); return result; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } },
  };
  return { DB, objects, BUCKET: { async put(key, value) { objects.set(key, value); }, async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; }, async delete(key) { objects.delete(key); } } };
}
function request(path, body, owner = 'owner-one', origin = 'https://site.test') {
  const headers = new Headers({ Origin: origin });
  if (owner) { headers.set('oai-authenticated-user-id', owner); headers.set('oai-authenticated-user-email', `${owner}@test.invalid`); }
  if (body && !(body instanceof FormData)) headers.set('Content-Type', 'application/json');
  return new Request(`https://site.test${path}`, { method: body ? 'POST' : 'GET', headers, body: body ? body instanceof FormData ? body : JSON.stringify(body) : undefined });
}

test('anonymous browsing uses the current image catalog while storage is sign-in gated', async () => {
  const env = environment();
  const original = await (await handleApi(request('/api/price-files', null, ''), env)).json();
  assert.deepEqual(original, initialPriceFiles);
  assert.equal(original.folders.length, 5);
  assert.equal(original.images[0].src, '/documents/toning-special1-landscape.png');
  assert.deepEqual(original.images.filter(image => image.folderId === 'toning').map(image => image.name), ['스페셜 토닝 1', '스페셜 토닝 2', '스페셜 토닝 3', '스페셜 토닝 4', '듀얼 토닝', '트리플 토닝', '흑자 제거']);
  assert.ok(!original.images.some(image => image.id === 'toning-original'));
  assert.deepEqual(original.images.filter(image => image.folderId === 'skinbooster').map(image => image.name), ['스킨부스터 3종', '리바이브', '리투오', '힐로웨이브']);
  assert.deepEqual(original.images.filter(image => image.folderId === 'acne').map(image => image.name), ['여드름 치료 원리', '여드름 치료 안내', '여드름 4주 패키지', '여드름 6주 패키지', '여드름 8주 패키지', '여드름 자국 지우기']);
  for (const image of original.images) {
    assert.ok(readFileSync(new URL(`../public${image.src}`, import.meta.url)).length > 0);
    for (const [orientation, source] of Object.entries(image.variants ?? {})) {
      const { width, height } = imageDimensions(new URL(`../public${source}`, import.meta.url));
      assert.equal(width > height, orientation === 'landscape', source);
    }
  }
  assert.equal((await handleApi(request('/api/price-files', { action: 'create-folder', name: '시도' }, ''), env)).status, 401);
  assert.equal((await handleApi(request('/api/price-files', { action: 'create-folder', name: '시도' }, 'one', 'https://elsewhere.test'), env)).status, 403);
});

test('upload, rename, move, reopen and delete persist with original image bytes and owner isolation', async () => {
  const env = environment();
  let data = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(data.images.length, 18);
  assert.equal((await (await handleApi(request('/api/price-files'), env)).json()).images.length, 18);
  data = await (await handleApi(request('/api/price-files', { action: 'create-folder', name: '추가 가격표', variant: 'flower' }), env)).json();
  const folder = data.folders.find(item => item.name === '추가 가격표');
  assert.ok(folder);
  const form = new FormData();
  const bytes = new Uint8Array([137,80,78,71,13,10,26,10,1,2,3]);
  form.set('file', new File([bytes], '테스트.png', { type: 'image/png' }));
  form.set('name', '스킨부스터 가격표'); form.set('folderId', folder.id);
  const added = await handleApi(request('/api/price-images', form), env);
  assert.equal(added.status, 201);
  data = await added.json();
  const image = data.images.find(item => item.name === '스킨부스터 가격표');
  const served = await handleApi(request(image.src), env);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), bytes);
  assert.equal((await handleApi(request(image.src, null, 'someone-else'), env)).status, 404);
  const other = await (await handleApi(request('/api/price-files', null, 'someone-else'), env)).json();
  assert.equal(other.images.length, 18);
  assert.equal((await handleApi(request('/api/price-files', { action: 'edit-image', id: image.id, name: '탈취', folderId: other.folders[0].id }, 'someone-else'), env)).status, 404);
  assert.equal((await handleApi(request('/api/price-files', { action: 'edit-image', id: image.id, name: '이동', folderId: other.folders[0].id }), env)).status, 400);
  const targetFolder = data.folders[1];
  await handleApi(request('/api/price-files', { action: 'edit-image', id: image.id, name: '수정한 가격표', folderId: targetFolder.id }), env);
  await handleApi(request('/api/price-files', { action: 'rename-folder', id: targetFolder.id, name: '새 프로그램' }), env);
  const reloaded = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(reloaded.images.find(item => item.id === image.id).folderId, targetFolder.id);
  assert.equal(reloaded.images.find(item => item.id === image.id).name, '수정한 가격표');
  assert.equal(reloaded.folders.find(item => item.id === targetFolder.id).name, '새 프로그램');
  const removed = await (await handleApi(request('/api/price-files', { action: 'delete-image', id: image.id }), env)).json();
  assert.equal(removed.images.length, 18);
  // Deleting moves it to the trash: hidden and not served, but the stored image stays until purged.
  assert.equal(env.objects.size, 1);
  assert.equal((await handleApi(request(`/api/price-images/${encodeURIComponent(image.id)}`), env)).status, 404);
  assert.equal((await handleApi(request('/api/price-files', { action: 'edit-image', id: image.id, name: '되살리기', folderId: targetFolder.id }), env)).status, 404);
});

test('existing accounts receive the skinbooster collection once without replacing saved images or resurrecting deleted ones', async () => {
  const env = environment();
  await env.DB.prepare('INSERT INTO price_folders (id, owner, name, variant, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind('owner-one:toning', 'owner-one', '내가 정리한 폴더', 'kitty', 1).run();
  await env.DB.prepare('INSERT INTO price_images (id, owner, folder_id, name, source, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('saved-image', 'owner-one', 'owner-one:toning', '기존 가격표', '/documents/toning-program.jpeg', 'image/jpeg', 1).run();
  const updated = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(updated.folders.length, 4);
  assert.equal(updated.folders[0].name, '내가 정리한 폴더');
  assert.equal(updated.images.length, 19);
  assert.equal(updated.images[0].name, '기존 가격표');
  const image = updated.images.find(item => item.name === '리바이브');
  await handleApi(request('/api/price-files', { action: 'delete-image', id: image.id }), env);
  const reloaded = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(reloaded.images.length, 18);
  assert.ok(!reloaded.images.some(item => item.id === image.id));
});

test('existing lifting folders receive the Serf pair once and retain user edits and deletion', async () => {
  const env = environment();
  await handleApi(request('/api/price-files'), env);
  await env.DB.prepare('DELETE FROM price_images WHERE id = ?').bind('owner-one:lifting-serf').run();
  await env.DB.prepare('UPDATE price_folders SET catalog_version = 0, name = ? WHERE id = ?')
    .bind('리프팅 상담', 'owner-one:lifting').run();
  const added = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(added.folders.find(item => item.id === 'owner-one:lifting').name, '리프팅 상담');
  assert.equal(added.images.filter(item => item.id === 'owner-one:lifting-serf').length, 1);
  assert.deepEqual(added.images.find(item => item.id === 'owner-one:lifting-serf').variants, {
    landscape: '/documents/lifting-serf-landscape.jpg', portrait: '/documents/lifting-serf-portrait.jpg',
  });
  await handleApi(request('/api/price-files', { action: 'edit-image', id: 'owner-one:lifting-serf', name: '세르프 상담', folderId: 'owner-one:other' }), env);
  const moved = (await (await handleApi(request('/api/price-files'), env)).json()).images.find(item => item.id === 'owner-one:lifting-serf');
  assert.equal(moved.name, '세르프 상담');
  assert.equal(moved.folderId, 'owner-one:other');
  await handleApi(request('/api/price-files', { action: 'delete-image', id: moved.id }), env);
  const reloaded = await (await handleApi(request('/api/price-files'), env)).json();
  assert.ok(!reloaded.images.some(item => item.id === moved.id));
});

test('invalid uploads and storage failures produce recoverable Korean errors', async () => {
  const env = environment();
  const data = await (await handleApi(request('/api/price-files'), env)).json();
  const form = new FormData();
  form.set('file', new File(['<svg onload=alert(1)>'], 'image.png', { type: 'image/png' }));
  form.set('folderId', data.folders[0].id); form.set('name', '금액표');
  assert.equal((await handleApi(request('/api/price-images', form), env)).status, 400);
  assert.equal(imageType(new Uint8Array([255,216,255]).buffer), 'image/jpeg');
  const unavailable = await worker.fetch(request('/api/price-files'), { DB: { prepare() { throw new Error('storage unavailable'); } } });
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json()).error, /다시 시도/);
});

test('existing acne folders receive six originals once while renames, moves and deletions remain saved', async () => {
  const env = environment();
  for (const [id, name] of [['acne', '여드름 상담 자료'], ['skinbooster', '스킨부스터']]) {
    await env.DB.prepare('INSERT INTO price_folders (id, owner, name, variant, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(`owner-one:${id}`, 'owner-one', name, 'kitty', 1).run();
  }
  const added = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(added.folders.find(item => item.id === 'owner-one:acne').name, '여드름 상담 자료');
  assert.equal(added.images.length, 14);
  await handleApi(request('/api/price-files', { action: 'edit-image', id: 'owner-one:acne-guide', name: '수정한 안내', folderId: 'owner-one:skinbooster' }), env);
  await handleApi(request('/api/price-files', { action: 'delete-image', id: 'owner-one:acne-four' }), env);
  const reloaded = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(reloaded.images.length, 13);
  assert.ok(!reloaded.images.some(item => item.id === 'owner-one:acne-four'));
  const moved = reloaded.images.find(item => item.id === 'owner-one:acne-guide');
  assert.equal(moved.name, '수정한 안내');
  assert.equal(moved.folderId, 'owner-one:skinbooster');
});

test('toning replacement removes only the old built-in image and preserves user content and later edits', async () => {
  const env = environment();
  await handleApi(request('/api/price-files'), env);
  await env.DB.prepare('DELETE FROM price_images WHERE owner = ? AND folder_id = ?').bind('owner-one', 'owner-one:toning').run();
  await env.DB.prepare('UPDATE price_folders SET catalog_version = 0, name = ? WHERE id = ?').bind('색소 상담', 'owner-one:toning').run();
  for (const [id, name] of [['owner-one:toning-original', '토닝 프로그램'], ['custom-toning', '직접 저장한 가격표']]) {
    await env.DB.prepare('INSERT INTO price_images (id, owner, folder_id, name, source, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, 'owner-one', 'owner-one:toning', name, '/documents/toning-program.jpeg', 'image/jpeg', 1).run();
  }
  const updated = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(updated.images.length, 19);
  assert.equal(updated.folders.find(item => item.id === 'owner-one:toning').name, '색소 상담');
  assert.ok(!updated.images.some(item => item.id === 'owner-one:toning-original'));
  assert.ok(updated.images.some(item => item.id === 'custom-toning'));
  assert.deepEqual(updated.images.filter(item => item.id.startsWith('owner-one:toning-')).map(item => item.name), ['스페셜 토닝 1', '스페셜 토닝 2', '스페셜 토닝 3', '스페셜 토닝 4', '듀얼 토닝', '트리플 토닝', '흑자 제거']);
  await handleApi(request('/api/price-files', { action: 'edit-image', id: 'owner-one:toning-special1', name: '수정한 토닝', folderId: 'owner-one:skinbooster' }), env);
  await handleApi(request('/api/price-files', { action: 'delete-image', id: 'owner-one:toning-special2' }), env);
  const reloaded = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(reloaded.images.length, 18);
  assert.ok(!reloaded.images.some(item => item.id === 'owner-one:toning-special2'));
  assert.equal(reloaded.images.find(item => item.id === 'owner-one:toning-special1').name, '수정한 토닝');
});

test('existing saved images receive orientation pairs without duplicating records or changing user organization', async () => {
  const env = environment();
  await handleApi(request('/api/price-files'), env);
  await handleApi(request('/api/price-files', { action: 'edit-image', id: 'owner-one:toning-special2', name: '상담용 토닝 2', folderId: 'owner-one:other' }), env);
  const data = await (await handleApi(request('/api/price-files'), env)).json();
  const paired = data.images.find(item => item.id === 'owner-one:toning-special2');
  assert.equal(paired.name, '상담용 토닝 2');
  assert.equal(paired.folderId, 'owner-one:other');
  assert.equal(data.images.length, 18);
  assert.deepEqual(paired.variants, {
    landscape: '/documents/toning-special2-landscape.png', portrait: '/documents/toning-special2-portrait.png',
  });
  assert.equal(paired.src, paired.variants.landscape);
  assert.equal(data.images.filter(item => item.variants?.portrait).length, 16);
  for (const id of ['toning-special1', 'toning-dual', 'acne-four', 'acne-six', 'acne-eight', 'acne-marks', 'skinbooster-overview', 'skinbooster-revive', 'skinbooster-re2o', 'skinbooster-hilowave', 'lifting-serf']) {
    const extension = id.startsWith('skinbooster-') || id === 'lifting-serf' ? 'jpg' : 'png';
    assert.deepEqual(data.images.find(item => item.id === `owner-one:${id}`).variants, {
      landscape: `/documents/${id}-landscape.${extension}`, portrait: `/documents/${id}-portrait.${extension}`,
    });
  }
  await handleApi(request('/api/price-files', { action: 'delete-image', id: paired.id }), env);
  const removed = await (await handleApi(request('/api/price-files'), env)).json();
  assert.ok(!removed.images.some(item => item.id === paired.id));
});

test('malformed requests are rejected as client errors instead of storage outages', async () => {
  const env = environment();
  const post = (path, body, type) => new Request(`https://site.test${path}`, { method: 'POST', body, headers: {
    Origin: 'https://site.test', 'Content-Type': type, 'oai-authenticated-user-id': 'owner-one', 'oai-authenticated-user-email': 'owner-one@test.invalid' } });
  for (const body of ['{bad', 'null', '"text"']) {
    const response = await worker.fetch(post('/api/price-files', body, 'application/json'), env);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /요청을 확인/);
  }
  assert.equal((await worker.fetch(post('/api/price-images', 'x', 'text/plain'), env)).status, 400);
  assert.equal((await worker.fetch(request('/api/price-images/%E0%A4%A'), env)).status, 404);
});

test('deleting a folder hides it and sends its price lists to the trash; restoring one brings the folder back', async () => {
  const env = environment();
  const before = await (await handleApi(request('/api/price-files'), env)).json();
  const folder = before.folders[0];
  const inside = before.images.filter(item => item.folderId === folder.id);
  assert.ok(inside.length > 0);
  assert.equal((await handleApi(request('/api/price-files', { action: 'delete-folder', id: folder.id }, 'someone-else'), env)).status, 404);
  const after = await (await handleApi(request('/api/price-files', { action: 'delete-folder', id: folder.id }), env)).json();
  assert.equal(after.folders.length, before.folders.length - 1);
  assert.equal(after.images.length, before.images.length - inside.length);
  assert.equal((await handleApi(request('/api/price-files', { action: 'delete-folder', id: folder.id }), env)).status, 404, 'already deleted');
  assert.equal((await handleApi(request('/api/price-files', { action: 'rename-folder', id: folder.id, name: '다시' }), env)).status, 404);
  // 다시 불러와도 기본 폴더가 되살아나지 않는다
  const again = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(again.folders.length, before.folders.length - 1);
  const restored = await handleApi(request('/api/desktop', { action: 'restore-file', type: 'price', id: inside[0].id }), env);
  assert.equal(restored.status, 200);
  const back = await (await handleApi(request('/api/price-files'), env)).json();
  assert.equal(back.folders.length, before.folders.length);
  assert.equal(back.images.filter(item => item.folderId === folder.id).length, 1);
});

test('user 11-26: 프로그램 비교 자료 — 파일로 넣기는 두 번 올려도 안 겹치고, 설명만 든 파일은 금액·구성을 그대로 둠, 라인, 사람마다 따로', async () => {
  const env = environment();
  const post = async (body, owner) => (await handleApi(request('/api/price-programs', body, owner), env)).json();
  const file = { action: 'import', format: 'dachaeum-programs',
    lines: [{ category: '색소', name: '가 라인', feature: '특징 글', fit: '맞춤 글' }],
    programs: [
      { category: '색소', name: '가 프로그램', price: 1000000, items: [{ name: '장비A', qty: 1 }, { name: '장비B', qty: 5 }], line: '가 라인', desc: '설명 한 줄', fit: '맞춤 한 줄' },
      { category: '색소', name: '나 프로그램', price: 1200000, items: [{ name: '장비A', qty: 1 }, { name: '점 제거', label: '기본 포함' }] },
    ] };
  await post(file);
  let res = await post(file);
  assert.equal(res.programs.length, 2); assert.equal(res.lines.length, 1);
  assert.equal(res.programs[0].desc, '설명 한 줄'); assert.equal(res.programs[0].line, '가 라인');
  assert.deepEqual(res.programs[1].items, [{ name: '장비A', qty: 1 }, { name: '점 제거', qty: null, label: '기본 포함' }]);
  res = await post({ action: 'import', format: 'dachaeum-programs', programs: [{ category: '색소', name: '나 프로그램', desc: '새 설명', fit: '새 맞춤' }] });
  assert.equal(res.programs[1].price, 1200000); assert.equal(res.programs[1].items.length, 2); assert.equal(res.programs[1].desc, '새 설명');
  res = await post({ action: 'save-line', id: res.lines[0].id, category: '색소', name: '바뀐 라인', feature: 'f', fit: 'g' });
  assert.equal(res.programs[0].line, '바뀐 라인');
  res = await post({ action: 'save', id: res.programs[0].id, category: '색소', name: '가 프로그램', price: '990000', items: [{ name: '장비A', qty: 2 }] });
  assert.equal(res.programs[0].price, 990000);
  assert.equal((await (await handleApi(request('/api/price-programs', null, 'owner-two'), env)).json()).programs.length, 0);
  res = await post({ action: 'delete', id: res.programs[1].id });
  assert.equal(res.programs.length, 1);
  assert.equal((await handleApi(request('/api/price-programs', { action: 'import', format: 'x', programs: [] }), env)).status, 400);
  // 이름을 가격표 이름으로 바꾼 파일(from = 예전 이름)은 그 줄을 고침 — 겹치지 않음, 두 번 올려도 같음
  const ren = { action: 'import', format: 'dachaeum-programs', programs: [{ category: '색소', name: '가 프로그램 (새 이름)', from: '가 프로그램', price: 990000, items: [{ name: '장비A', qty: 2 }], desc: 'd' }] };
  res = await post(ren); res = await post(ren);
  assert.deepEqual(res.programs.map(p => p.name), ['가 프로그램 (새 이름)']);
});

test('user 12-02: 프로그램 파일 patch는 든 칸만 고치고 라인·설명·순서는 그대로', async () => {
  const env = environment();
  const post = async (body) => (await handleApi(request('/api/price-programs', body), env)).json();
  await post({ action: 'import', format: 'dachaeum-programs', programs: [
    { category: '색소', name: '가', price: 1, items: [{ name: 'A', qty: 1 }], line: 'L', desc: '설명', fit: 'f' },
    { category: '색소', name: '나', price: 2, items: [{ name: 'B', qty: 1 }, { name: '점', label: '포함' }], line: 'L', desc: '설명2' },
  ] });
  const res = await post({ action: 'import', format: 'dachaeum-programs', patch: true, programs: [{ category: '색소', name: '나', price: 3, items: [{ name: 'B', qty: 1 }] }] });
  assert.deepEqual(res.programs.map(p => p.name), ['가', '나']);
  const b = res.programs[1];
  assert.equal(b.price, 3); assert.deepEqual(b.items, [{ name: 'B', qty: 1 }]); assert.equal(b.desc, '설명2'); assert.equal(b.line, 'L');
  assert.equal(res.programs[0].desc, '설명');
});

test('user 11-27: 프로그램 파일의 drop_categories는 예전 탭 자료만 지움', async () => {
  const env = environment();
  const post = async (body) => (await handleApi(request('/api/price-programs', body), env)).json();
  await post({ action: 'import', format: 'dachaeum-programs', lines: [{ category: '흉터·모공', name: 'L' }], programs: [{ category: '흉터·모공', name: '가', price: 1, items: [] }, { category: '색소', name: '나', price: 2, items: [] }] });
  const res = await post({ action: 'import', format: 'dachaeum-programs', drop_categories: ['흉터·모공', '흉터'], programs: [{ category: '흉터', name: '가', price: 3, items: [] }] });
  assert.deepEqual(res.programs.map(p => `${p.category}/${p.name}`).sort(), ['색소/나', '흉터/가']);
  assert.equal(res.lines.length, 0);
});

test('user 11-28: 프로그램 파일의 drop_programs는 겹친 예전 이름만 지움', async () => {
  const env = environment();
  const post = async (body) => (await handleApi(request('/api/price-programs', body), env)).json();
  await post({ action: 'import', format: 'dachaeum-programs', programs: [{ category: '홍조', name: '가 5회', price: 1, items: [] }, { category: '홍조', name: '가 (5회)', price: 1, items: [] }, { category: '홍조', name: '나', price: 2, items: [] }] });
  const res = await post({ action: 'import', format: 'dachaeum-programs', drop_programs: [{ category: '홍조', name: '가 5회' }, { category: '홍조', name: '나' }, { category: '홍조', name: '없음' }], programs: [{ category: '홍조', name: '나', price: 3, items: [] }] });
  assert.deepEqual(res.programs.map(p => p.name).sort(), ['가 (5회)', '나']);
});

test('user 12-15: 지우기만 든 프로그램 파일(drop_programs만)도 받아서 그 줄만 지움', async () => {
  const env = environment();
  const post = async (body) => (await handleApi(request('/api/price-programs', body), env)).json();
  await post({ action: 'import', format: 'dachaeum-programs', programs: [{ category: '색소', name: '가 10회 (나 S.V)', price: 1, items: [] }, { category: '색소', name: '다', price: 2, items: [] }] });
  const res = await post({ action: 'import', format: 'dachaeum-programs', drop_programs: [{ category: '색소', name: '가 10회 (나 S.V)' }, { category: '색소', name: '없는 이름' }] });
  assert.deepEqual(res.programs.map(p => p.name), ['다']);
});

test('user 12-15: 지우기 이름이 띄어쓰기·S.V/서비스·포함만 달라도 같은 탭의 그 줄을 지움', async () => {
  const env = environment();
  const post = async (body) => (await handleApi(request('/api/price-programs', body), env)).json();
  await post({ action: 'import', format: 'dachaeum-programs', programs: [{ category: '색소', name: '토닝 + LDM 트리플 10회(스타룩스1540 S.V)', price: 1, items: [] }, { category: '색소', name: '다', price: 2, items: [] }] });
  const res = await post({ action: 'import', format: 'dachaeum-programs', drop_programs: [{ category: '색소', name: '토닝 + LDM 트리플 10회 (스타룩스 1540 서비스 포함)' }] });
  assert.deepEqual(res.programs.map(p => p.name), ['다']);
  const none = await (await handleApi(request('/api/price-programs', { action: 'import', format: 'dachaeum-programs', drop_programs: [{ category: '색소', name: '없음' }] }), env)).json();
  assert.equal(none.error, '지울 프로그램을 찾지 못했어요.');
});
