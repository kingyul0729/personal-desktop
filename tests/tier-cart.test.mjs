import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({ entryPoints: ['src/app/tierCart.ts'], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' });
const c = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const at = { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 };
const sp = (label, price, extra = {}) => ({ ...at, label, price, ...extra });
const sheets = [
  { folder: '스킨부스터', name: '스킨부스터', spots: [sp('힐로웨이브 2cc · 1회', 550000), sp('힐로웨이브 2cc · 3회', 1540000), sp('벨로테로 리바이브 2cc · 1회', 660000), sp('벨로테로 리바이브 2cc · 3회', 1650000), sp('벨로테로 리바이브 2cc · 1회 · 리프팅 고객', 550000)] },
  { folder: '스킨부스터', name: '스킨부스터', spots: [sp('힐로웨이브 2cc · 1회', 550000), sp('힐로웨이브 2cc · 3회', 1540000)] }, // 세로 그림 — 같은 가격은 하나로
  { folder: '리프팅', name: '세르프 리프팅 (대표 원장님)', spots: [sp('세르프 600샷', 1980000)] },
  { folder: '리프팅', name: '세르프 리프팅 (부원장님)', spots: [sp('세르프 600샷', 1760000)] },
  { folder: '제모', name: '남성 얼굴 제모 패키지', spots: [sp('남성 인중·턱 제모 패키지 · 5회', 550000), sp('남성 인중·턱 제모 패키지 · 10회', 990000)] },
];

test('user 12-16 그림: 힐로웨이브 55 + 벨로테로 리바이브 66 = 121 → 108.9 · 102.85 · 96.8 (12.1 · 18.15 · 24.2 절약)', () => {
  const all = c.buildCatalog(sheets);
  const hilo = all.find(x => x.name === '힐로웨이브'), belo = all.find(x => x.name === '벨로테로 리바이브' && !x.blocked);
  assert.equal(hilo.sub, '2cc'); assert.deepEqual(hilo.variants.map(v => v.n), [1, 3]);
  const t = c.cartTotals([hilo, belo]);
  assert.equal(t.total, 1210000);
  assert.deepEqual(t.tiers.map(x => [x.won, x.save, x.rate]), [[1089000, 121000, 10], [1028500, 181500, 15], [968000, 242000, 20]]);
  const three = c.cartTotals([{ ...hilo, pick: 1 }, belo]); // 회수 바꾸면 바로 다시 계산
  assert.equal(three.total, 1540000 + 660000);
});

test('user 12-16: 할인 제외(제모 패키지·리프팅 고객가)는 할인 없이 그대로 더함, 원장님마다 금액이 다르면 따로', () => {
  const all = c.buildCatalog(sheets);
  assert.equal(all.filter(x => x.name === '힐로웨이브').length, 1);
  const lift = all.filter(x => x.name === '세르프 600샷');
  assert.deepEqual(lift.map(x => [x.sub, x.variants[0].price]), [['대표 원장님', 1980000], ['부원장님', 1760000]]);
  const pkg = all.find(x => x.cat === '제모'); assert.ok(pkg.blocked); assert.equal(pkg.name, '남성 인중·턱 제모 패키지');
  const hilo = all.find(x => x.name === '힐로웨이브');
  const t = c.cartTotals([hilo, pkg]);
  assert.equal(t.total, 1100000);
  assert.deepEqual(t.tiers.map(x => x.won), [495000 + 550000, 467500 + 550000, 440000 + 550000]);
  assert.equal(c.cartTotals([pkg]).tiers.length, 0);
  assert.ok(all.find(x => x.sub.includes('리프팅 고객')).blocked);
});

test('user 12-16: 시술명 검색은 띄어쓰기 무시, 재티켓팅은 재티켓팅 탭 시술에만 5%', () => {
  const all = c.buildCatalog(sheets);
  assert.deepEqual(all.filter(x => c.matchItem(x, '리바 이브')).map(x => x.name), ['벨로테로 리바이브', '벨로테로 리바이브']);
  const hilo = all.find(x => x.name === '힐로웨이브');
  const scar = c.itemFromSpot(sp('피코프락셀 · CROSS · 양볼', 1760000), [], '흉터');
  const t = c.cartTotals([scar, hilo], cat => /흉터/.test(cat));
  assert.equal(t.re.won, 1672000 + 550000); assert.equal(t.re.save, 88000);
});

test('user 12-16 밤: 시술 추가 = 프로그램 | 개별 시술(1회 시술 단가표, 카테고리는 가격마다 group), 부위·회차는 한 시술로 묶어 펼침', () => {
  const sh = [...sheets, { folder: '1회 시술 단가표', name: '1회 시술 단가표 1', spots: [
    sp('맥스지', 330000, { group: '홍조' }), sp('맥스지 · 양볼 + 콧등 · 1회', 220000, { group: '홍조' }), sp('맥스지 · 양볼 + 콧등 · 3회', 550000, { group: '홍조' }),
    sp('바스큐라 + 크라이오', 220000, { group: '홍조' }), sp('서브시전 · 1cm 기준', 55000, { group: '흉터·모공' })] }];
  const g = c.groupCatalog(c.buildCatalog(sh));
  const max = g.find(x => x.name === '맥스지');
  assert.equal(max.tab, 'single'); assert.equal(max.cat, '홍조');
  assert.deepEqual(max.parts.map(p => [p.sub, p.variants.map(v => [v.n, v.price])]), [['', [[null, 330000]]], ['양볼 + 콧등', [[1, 220000], [3, 550000]]]]);
  assert.ok(!c.groupSingle(max));
  const vas = g.find(x => x.name === '바스큐라 + 크라이오'); assert.ok(c.groupSingle(vas));
  assert.equal(g.find(x => x.name === '서브시전').parts[0].sub, '1cm 기준');
  const lift = g.find(x => x.name === '세르프 600샷'); assert.equal(lift.tab, 'program'); assert.deepEqual(lift.parts.map(p => p.sub), ['대표 원장님', '부원장님']);
  assert.ok(c.PROGRAM_CATS.includes('스킨부스터') && c.SINGLE_CATS.includes('흉터·모공') && !c.PROGRAM_CATS.includes('1회 시술 단가표'));
});
