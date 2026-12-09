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
});
