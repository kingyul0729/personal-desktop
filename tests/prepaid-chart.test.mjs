import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatePrepaid, emptyPrepaidInput } from '../src/app/prepaid.ts';
import { chartClipboardContent, chartPaymentLabels, copyChartContent, createPrepaidChart } from '../src/app/prepaidChart.ts';

const input = extra => ({ ...emptyPrepaidInput, tier: 300, balance: '15.29', normalPrice: '154', ...extra });
const chart = (values, method = 'card', context) => createPrepaidChart(calculatePrepaid(values), method, context);
const text = (values, method = 'card', context) => chartClipboardContent(chart(values, method, context).lines).text;

test('user 12-09: chart wording 선 N만원 (NP 카OK 무N) · 티켓팅 -P · 차액 P', () => {
  assert.equal(text(input({ mode: 'balance' })), '티켓팅 -15.29P\n추가 수납 1,233,100원 (카OK)\n차액 0P · 사용완료');
  assert.equal(text(input({ mode: 'purchase' })), '선 300만원 (300P 카OK)\n티켓팅 -138.6P\n차액 176.69P');
  const c = createPrepaidChart(calculatePrepaid(input({ mode: 'purchase', tier: 400 })), 'card', { subject: '', program: '스페셜 토닝 01', familyShared: false, owner: '' }, 3);
  assert.equal(chartClipboardContent(c.lines).text, '선 400만원 (400P 카OK 무3)\n스페셜 토닝 01 티켓팅 -130.9P\n차액 284.39P');
  assert.equal(text(input({ mode: 'purchase' }), 'cash'), '선 300만원 (300P 현금)\n티켓팅 -138.6P\n차액 176.69P');
});

test('chart shows deposit, receivable, over-collection and shortfall only when they exist', () => {
  assert.equal(text(input({ balance: '200' }), ''), '티켓팅 -138.6P\n차액 61.4P');
  assert.equal(text(input({ mode: 'purchase', hasDeposit: true })), '선 300만원 (300P 카OK)\n티켓팅 -138.6P\n예약금 300,000원\n차액 176.69P');
  assert.equal(text(input({ collected: '100' }), 'cash'), '티켓팅 -15.29P\n추가 수납 1,000,000원 (현금)\n미수금 233,100원\n차액 0P');
  assert.equal(text(input({ collected: '130' }), 'transfer'), '티켓팅 -15.29P\n추가 수납 1,300,000원 (계좌이체)\n초과 수납 66,900원\n차액 0P · 사용완료');
  assert.equal(text(input({ mode: 'purchase', balance: '', normalPrice: '400' })), '선 300만원 (300P 카OK)\n티켓팅 -300P\n시술비 부족분 600,000원\n차액 0P');
});

test('colors: purchase line red, remaining blue, used-up red', () => {
  const lines = chart(input({ mode: 'purchase' })).lines;
  assert.equal(lines[0][0].tone, 'red');
  assert.equal(lines.at(-1)[0].tone, 'blue');
  assert.equal(chart(input({ mode: 'balance' })).lines.at(-1)[0].tone, 'red');
  assert.match(chartClipboardContent(lines).html, /color:#2168ce">차액 176.69P/);
});

test('a collected amount needs a payment method before copying', () => {
  assert.deepEqual(Object.values(chartPaymentLabels), ['카드', '현금', '계좌이체', '복합']);
  for (const method of Object.keys(chartPaymentLabels)) assert.ok(chart(input({ mode: 'purchase' }), method).canCopy);
  const noMethod = chart(input({ mode: 'purchase' }), '');
  assert.deepEqual([noMethod.needsPaymentMethod, noMethod.canCopy], [true, false]);
  assert.equal(chart(input({ balance: '200' }), '').canCopy, true);
  assert.equal(chart(input({ balance: '' })), null);
});

test('family-shared chart lists the owner and subject without inventing data', () => {
  const ctx = { subject: '딸 김○○', program: '여드름 관리', familyShared: true, owner: '어머니 박○○' };
  assert.equal(text(input({ mode: 'purchase' }), 'card', ctx), '선 300만원 (300P 카OK)\n선불권 보유자: 어머니 박○○\n딸 김○○\n여드름 관리 티켓팅 -138.6P\n차액 176.69P');
  assert.equal(chart(input({ mode: 'purchase' }), 'card', { ...ctx, owner: '' }).canCopy, false);
});

test('rich clipboard carries identical plain wording and HTML colors, with a plain fallback', async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  let written;
  class Item { constructor(parts) { this.parts = parts; } }
  try {
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: Item });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { async write(items) { written = items[0].parts; } } } });
    const content = chartClipboardContent(chart(input({ mode: 'purchase', hasDeposit: true, deposit: '30' })).lines);
    assert.equal(await copyChartContent(content), 'rich');
    assert.equal(await written['text/plain'].text(), content.text);
    assert.equal(await written['text/html'].text(), content.html);
    let plain;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: {
      async write() { throw new Error('HTML unsupported'); }, async writeText(value) { plain = value; },
    } } });
    assert.equal(await copyChartContent(content), 'plain');
    assert.equal(plain, content.text);
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator); else delete globalThis.navigator;
    if (originalItem) Object.defineProperty(globalThis, 'ClipboardItem', originalItem); else delete globalThis.ClipboardItem;
  }
});
