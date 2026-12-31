import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const out = await build({ entryPoints: ['src/app/staleReload.ts'], bundle: true, write: false, format: 'esm' });
const { staleReload } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

test('user 12-31: 보고서가 숨어 있을 때 예약표·성과를 여러 번 바꿔도 다시 볼 때 한 번만 새로 읽는다', () => {
  let n = 0; const s = staleReload(() => { n++; });
  s.show(true); assert.equal(n, 0); // 처음 여는 것은 화면이 스스로 읽음
  s.show(false); s.changed(); s.changed(); s.changed(); assert.equal(n, 0);
  s.show(true); assert.equal(n, 1);
  s.show(false); s.show(true); assert.equal(n, 1); // 바뀐 것이 없으면 안 읽음
});

test('user 12-31: 보고서를 보고 있을 때 바뀌면 바로 새로 읽는다', () => {
  let n = 0; const s = staleReload(() => { n++; });
  s.show(true); s.changed(); assert.equal(n, 1);
});
