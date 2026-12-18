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

test('user 12-18: 재티켓팅 5% 안 되는 관리 — 1회 · 추가 · 여드름 4회(카프리 4회는 됨) · 문신 제거 · 토닝 + 비타민 관리 · 제모 부위 패키지 · 1회 시술 단가표, 토닝 + 비타민 관리는 선결제권도 안 됨', () => {
  const sh = [
    { folder: '제모', name: '여성 얼굴 제모', spots: [sp('여성 이마 제모 · 1회', 88000), sp('여성 이마 제모 · 5회', 330000)] },
    { folder: '제모', name: '제모 패키지 할인', spots: [sp('제모 2부위 패키지 · 팔 전체', 594000)] },
    { folder: '색소', name: '토닝 프로그램', spots: [sp('토닝 + 비타민 관리', 990000), sp('토닝 + LDM 트리플', 1540000)] },
    { folder: '여드름', name: '여드름 프로그램', spots: [sp('여드름 프로그램 4회', 385000), sp('여드름 프로그램 6회', 770000)] },
    { folder: '1회 시술 단가표', name: '1회 시술 단가표 3', spots: [sp('알렉스', 220000, { group: '색소' })] },
    { folder: '여드름', name: '여드름 + 카프리', spots: [sp('여드름 프로그램 4회 + 카프리 레이저 2회 · 부분', 561000)] },
    { folder: '색소', name: '문신 제거', spots: [sp('눈썹 문신 · 1회', 220000), sp('눈썹 문신 · 3회', 550000)] },
  ];
  const one = (s, sp0) => c.itemFromSpot(sp0, s.spots, s.folder, s.name);
  const [face, pkg, ton, acne, single, capri, tattoo] = sh;
  assert.equal(c.reOk(one(capri, capri.spots[0])), true); // 카프리를 더한 4회는 5% 됨
  const t3 = one(tattoo, tattoo.spots[1]); assert.equal(c.reOk({ ...t3, pick: 1 }), false); assert.equal(t3.blocked, false); // 문신 제거는 선결제권만
  const f1 = one(face, face.spots[0]), f5 = { ...f1, pick: 1 };
  assert.equal(c.reOk(f1), false); assert.equal(c.reOk(f5), true);
  assert.equal(c.reOk(one(pkg, pkg.spots[0])), false);
  const vit = one(ton, ton.spots[0]);
  assert.equal(vit.blocked, true); assert.equal(c.reOk(vit), false);
  assert.equal(c.reOk(one(ton, ton.spots[1])), true);
  assert.equal(c.reOk(one(acne, acne.spots[0])), false); assert.equal(c.reOk(one(acne, acne.spots[1])), true);
  assert.equal(c.reOk(one(single, single.spots[0])), false);
  const sum = c.cartTotals([f5, vit], () => true);
  assert.equal(sum.re.won, Math.ceil(330000 * 0.95) + 990000);
  assert.equal(sum.disc, 330000);
});

test('user 12-18 결제 금액: 할인과 추가 충전 따로 — 충전 없이도 기존 등급 할인, 부족분만 오늘 결제', () => {
  const sh = { folder: '여드름', name: '여드름 프로그램', spots: [sp('여드름 프로그램 6회', 770000)] };
  const sb = { folder: '스킨부스터', name: '스킨부스터', spots: [sp('힐로웨이브 2cc · 1회 · 리프팅 고객', 440000)] };
  const a = c.itemFromSpot(sh.spots[0], sh.spots, sh.folder, sh.name), b = c.itemFromSpot(sb.spots[0], sb.spots, sb.folder, sb.name);
  // 10%·충전 없음·잔액 0: 할인 77,000 → 693,000 + 440,000(할인 제외) 모두 부족분
  let r = c.payCalc([a, b], 300, 0, 0);
  assert.deepEqual([r.total, r.discount, r.after, r.deduct, r.remain, r.short, r.today], [1210000, 77000, 1133000, 0, 0, 1133000, 1133000]);
  // 잔액 50만 → 차감 50만, 부족 633,000
  r = c.payCalc([a, b], 300, 500000, 0);
  assert.deepEqual([r.deduct, r.remain, r.short, r.today], [500000, 0, 633000, 633000]);
  // 잔액 50만 + 300만 충전 → 남는 잔액 2,367,000, 오늘 결제 = 충전 300만만
  r = c.payCalc([a, b], 300, 500000, 3000000);
  assert.deepEqual([r.deduct, r.remain, r.short, r.today], [1133000, 2367000, 0, 3000000]);
  // 잔액만으로 충분 → 오늘 0
  r = c.payCalc([a], 500, 1000000, 0);
  assert.deepEqual([r.discount, r.after, r.remain, r.today], [154000, 616000, 384000, 0]);
  // 재등록 5%, 할인 없음
  assert.equal(c.payCalc([a], 're', 0, 0).discount, 38500);
  assert.equal(c.payCalc([a, b], 0, 0, 0).discount, 0);
});

test('user 12-18 제모 부위 패키지: 5회 부위 2개 10% · 3개 20%, 겨드랑이·인중·입술 밑·1회·패키지 장은 셈에서 빠짐, 4부위 이상 없음', () => {
  const face = { folder: '제모', name: '여성 얼굴 제모', spots: [sp('여성 헤어라인 제모 · 1회', 88000), sp('여성 헤어라인 제모 · 5회', 330000), sp('여성 이마 제모 · 5회', 330000), sp('여성 구렛나루 제모 · 5회', 165000), sp('여성 인중 제모 · 5회', 88000)] };
  const body = { folder: '제모', name: '신체 제모', spots: [sp('팔 (상완 / 하완 각각) 제모 · 1회', 77000), sp('팔 (상완 / 하완 각각) 제모 · 5회', 330000), sp('여성 겨드랑이 제모 · 5회', 88000)] };
  const pk = { folder: '제모', name: '제모 패키지 할인', spots: [sp('제모 2부위 패키지 · 팔 전체', 594000)] };
  const it = (sh, i) => c.itemFromSpot(sh.spots[i], sh.spots, sh.folder, sh.name);
  const hair5 = it(face, 1), fore = it(face, 2), side = it(face, 3), injung = it(face, 4), arm5 = it(body, 1), pit = it(body, 2);
  assert.equal(c.hairPkg([hair5]), null);
  // 헤어라인 + 이마 = 66만 → 10% 6.6만
  assert.deepEqual(c.hairPkg([hair5, fore]), { n: 2, rate: 10, save: 66000, won: 594000 });
  // 헤어라인 + 구레나룻 + 이마 = 82.5만 → 20%
  assert.deepEqual(c.hairPkg([hair5, side, fore]), { n: 3, rate: 20, save: 165000, won: 660000 });
  // 얼굴 + 신체 섞어도 됨, 팔 상완·하완은 같은 줄 두 번
  assert.equal(c.hairPkg([arm5, arm5]).won, 594000);
  assert.equal(c.hairPkg([hair5, arm5]).rate, 10);
  // 인중·겨드랑이는 셈에서 빼고 그대로 더함
  assert.deepEqual(c.hairPkg([hair5, fore, injung, pit]), { n: 2, rate: 10, save: 66000, won: 594000 + 88000 + 88000 });
  // 1회는 안 셈, 패키지 장(할인 제외)도 안 셈
  assert.equal(c.hairPkg([{ ...hair5, pick: 0 }, fore]), null);
  assert.equal(c.hairPkg([it(pk, 0), fore]), null);
  // 4부위 이상 = 패키지 없음
  assert.equal(c.hairPkg([hair5, fore, side, arm5]), null);
  // 결제 금액 화면 '부위 패키지'
  const r = c.payCalc([hair5, fore], 'pkg', 0, 0);
  assert.deepEqual([r.discount, r.today], [66000, 594000]);
});
