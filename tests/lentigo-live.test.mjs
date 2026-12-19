import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const load = async () => {
  const out = await build({ entryPoints: ['src/app/lentigoLive.ts'], bundle: true, format: 'esm', write: false, platform: 'neutral' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};

test('user 12-19: 흑자 개수 조절 — 흑자마다 금액 합에 개수별 할인 한 번, 5개부터 원장님 협의', async () => {
  const { liveCalc, liveDiff, liveAdd, liveRemove, liveCycle, LIVE_MAX } = await load();
  const W = 10000;
  assert.deepEqual(liveCalc([33 * W]), { n: 1, normal: 330000, rate: 0, final: 330000 });
  assert.equal(liveCalc([33 * W, 33 * W]).final, 594000); // 66만 − 10%
  assert.equal(liveCalc([33 * W, 33 * W, 44 * W]).final, 880000); // 110만 − 20%
  assert.equal(liveCalc([33 * W, 33 * W, 44 * W, 44 * W]).final, 1078000); // 154만 − 30%
  assert.equal(liveCalc([33 * W, 44 * W, 55 * W, 66 * W, 33 * W]).final, null);
  assert.deepEqual(liveDiff(1650000, 880000), { kind: 'right', won: 770000 });
  assert.deepEqual(liveDiff(1650000, 1650000), { kind: 'same', won: 0 });
  assert.deepEqual(liveDiff(1650000, 1700000), { kind: 'left', won: 50000 });
  assert.equal(liveDiff(1650000, null).kind, 'nego');
  // 더하면 지금 고른 크기, 빼면 마지막 것부터, 1개 아래로 안 줄어듦, 누르면 다음 크기
  assert.deepEqual(liveAdd([0], 2), [0, 2]);
  assert.deepEqual(liveRemove([0, 2, 1]), [0, 2]);
  assert.deepEqual(liveRemove([0]), [0]);
  assert.equal(liveAdd([0, 0, 0, 0, 0, 0], 0).length, LIVE_MAX);
  assert.deepEqual(liveCycle([0, 3, 1], 1, 4), [0, 0, 1]);
});

test('user 12-19: 흑자 크기 및 개수 창 — 크기별 개수 ↔ 흑자 목록', async () => {
  const { liveCounts, liveFromCounts, liveCalc } = await load();
  assert.deepEqual(liveCounts([0, 2, 0], 4), [2, 0, 1, 0]);
  assert.deepEqual(liveFromCounts([1, 1, 0, 0]), [0, 1]);
  assert.equal(liveCalc([33, 44].map(x => x * 10000)).final, 693000); // 그림 예시 33만 + 44만 − 10% = 69.3만원
});
