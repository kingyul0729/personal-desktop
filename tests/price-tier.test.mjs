import assert from 'node:assert/strict';
import test from 'node:test';
import { tierMatch } from '../src/app/priceTier.ts';

const tier = ['색소 스페셜 토닝 01', '색소 스페셜 토닝 02', '색소 스페셜 토닝 03', '색소 스페셜 토닝 04', '색소 토닝 프로그램 1', '색소 토닝 프로그램 2'].map(name => ({ name }));
const lift = ['리프팅 올리지오 리프팅 (대표 원장님)', '리프팅 올리지오 리프팅 (부원장님)', '리프팅 세르프 리프팅 (대표 원장님)', '리프팅 세르프 리프팅 (부원장님)'].map(name => ({ name }));

test('user 12-09: 정가 가격표 이름으로 같은 시술의 선결제 가격표를 찾음', () => {
  assert.equal(tierMatch(tier, '색소', '스페셜 토닝 03')?.name, '색소 스페셜 토닝 03');
  assert.equal(tierMatch(tier, '색소', '스페셜 토닝 3')?.name, '색소 스페셜 토닝 03');
  assert.equal(tierMatch(tier, '색소', '토닝 프로그램 2')?.name, '색소 토닝 프로그램 2');
  assert.equal(tierMatch(lift, '리프팅', '세르프 (부원장님)')?.name, '리프팅 세르프 리프팅 (부원장님)');
  assert.equal(tierMatch(lift, '리프팅', '올리지오 리프팅 (대표원장님)')?.name, '리프팅 올리지오 리프팅 (대표 원장님)');
  assert.equal(tierMatch(lift, '리프팅', '울쎄라 (부원장님)'), undefined);
  // 반대로(선결제 → 정가)도 같은 규칙
  assert.equal(tierMatch([{ name: '스페셜 토닝 01' }, { name: '스페셜 토닝 02' }], '색소', '색소 스페셜 토닝 02')?.name, '스페셜 토닝 02');
});

test('user 12-09: 선결제권 적용가 = 정가에서 10·15·20% 한 번, 원 단위', async () => {
  const { tierPrices, spotsFor } = await import('../src/app/priceTier.ts');
  assert.deepEqual(tierPrices(1320000).map(x => [x.t, x.won, x.save]), [['300', 1188000, 132000], ['400', 1122000, 198000], ['500', 1056000, 264000]]);
  assert.deepEqual(tierPrices(165000).map(x => x.won), [148500, 140250, 132000]);
  assert.deepEqual(tierPrices(1320000).map(x => x.rate), [10, 15, 20]);
  const sheets = [{ folder: '색소', name: '스페셜 토닝 01', spots: [{ x: 0.9, y: 0.1, price: 1320000, label: '스페셜 토닝 01' }] }];
  assert.equal(spotsFor(sheets, '색소', '스페셜 토닝 1').length, 1);
  assert.equal(spotsFor(sheets, '홍조', '스페셜 토닝 01').length, 0);
  // 앱 그림 이름이 조금 달라도 한쪽 낱말이 모두 들어 있으면 같은 그림, 원장님이 다르면 아님
  const lift = [{ folder: '리프팅', name: '올리지오 리프팅 (대표 원장님)', spots: [{ price: 1100000 }] }, { folder: '리프팅', name: '올리지오 리프팅 (부원장님)', spots: [{ price: 990000 }] }];
  assert.equal(spotsFor(lift, '리프팅', '올리지오 (부원장님)')[0].price, 990000);
  assert.equal(spotsFor(lift, '리프팅', '올리지오 리프팅')[0], undefined);
  assert.equal(spotsFor(lift, '리프팅', '울쎄라 리프팅 (대표 원장님)')[0], undefined);
});

test('user 12-09: 선결제권 할인 제외 — 이벤트가 · 제모 부위 패키지 · 리프팅 고객가 상품은 정가 그대로', async () => {
  const { tierExcluded, tierPriceFor } = await import('../src/app/eventCompare.ts');
  assert.equal(tierExcluded({ category: '이벤트', name: '올리지오 600샷 패키지' }), true);
  assert.equal(tierExcluded({ category: '제모', name: '여성 겨드랑이 + 인중 패키지' }), true);
  assert.equal(tierExcluded({ category: '제모', name: '팔 전체', line: '신체 패키지' }), true);
  assert.equal(tierExcluded({ category: '제모', name: '여성 겨드랑이 5회' }), false);
  assert.equal(tierExcluded({ category: '스킨부스터', name: '리쥬란 1회 · 리프팅 고객' }), true);
  assert.equal(tierExcluded({ category: '리프팅', name: '리투오 1회 · 리프팅 병행' }), true);
  assert.equal(tierExcluded({ category: '색소', name: '스페셜 토닝 01' }), false);
  assert.equal(tierPriceFor({ category: '이벤트', name: 'x', price: 990000 }, 300), 990000);
  assert.equal(tierPriceFor({ category: '색소', name: '스페셜 토닝 01', price: 1320000 }, 300), 1188000);
  assert.equal(tierPriceFor({ category: '색소', name: '스페셜 토닝 01', price: 1320000 }, 0), 1320000);
});

test('user 12-09: 그림 칸 값으로 짝 — 이름이 달라도 같은 그림이면 그 위치 자료, 비슷한 장끼리 헷갈리면 안 붙음', async () => {
  const { gridMatch, spotsFor, GRID_W, GRID_H } = await import('../src/app/priceTier.ts');
  const make = f => btoa(String.fromCharCode(...Array.from({ length: GRID_W * GRID_H }, (_, i) => f(i))));
  const a = make(i => (i * 7) % 256), b = make(i => (i * 7 + (i < 6 ? 120 : 0)) % 256), c = make(i => (i * 13) % 256);
  const sheets = [{ folder: '리프팅', name: '세르프 (대표)', grid: a, spots: [{ price: 1 }] }, { folder: '리프팅', name: '세르프 (부)', grid: b, spots: [{ price: 2 }] }];
  assert.equal(gridMatch(sheets, a)?.name, '세르프 (대표)');
  assert.equal(gridMatch(sheets, c), undefined);
  assert.equal(spotsFor(sheets, '리프팅', 'IMG_1234', b)[0].price, 2);
  assert.deepEqual(spotsFor(sheets, '리프팅', 'IMG_1234'), []);
});

test('user 12-15: 같은 그림을 화면 위치만 달리 뽑은 장이 여럿이면 가장 가까운 장', async () => {
  const { spotsFor, GRID_W, GRID_H } = await import('../src/app/priceTier.ts');
  const make = f => btoa(String.fromCharCode(...Array.from({ length: GRID_W * GRID_H }, (_, i) => f(i))));
  const live = make(i => (i * 7) % 256), near = make(i => ((i * 7) % 256) ^ (i < 4 ? 128 : 0)), same = live;
  const sheets = [{ folder: '보톡스', name: '보톡스', grid: near, spots: [{ price: 1 }] }, { folder: '보톡스', name: '보톡스', grid: same, spots: [{ price: 2 }] }];
  assert.equal(spotsFor(sheets, '보톡스', '보톡스', live)[0].price, 2);
});

test('user 12-16: 대표·부원장 가격표가 함께 있는 탭만 원장님으로 나눔, 원장님 없는 장은 양쪽에', async () => {
  const { doctorPages } = await import('../src/app/priceTier.ts');
  const pages = [{ name: '올리지오 (대표 원장님)' }, { name: '올리지오 (부원장님)' }, { name: '울쎄라' }, { name: '세르프 (대표 원장님)' }];
  assert.deepEqual(doctorPages(pages, 'main').map(x => x.name), ['올리지오 (대표 원장님)', '울쎄라', '세르프 (대표 원장님)']);
  assert.deepEqual(doctorPages(pages, 'sub').map(x => x.name), ['올리지오 (부원장님)', '울쎄라']);
  assert.equal(doctorPages([{ name: '스페셜 토닝 01' }, { name: '세르프 (대표 원장님)' }], 'main'), null);
});
