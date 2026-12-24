import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { calculatorNumber, emptyCalculatorInputs, normalizeCalculatorInput } from '../src/app/calculatorInput.ts';

// Render real components without a browser; keep the bundle entirely in memory.
const bundled = await build({
  stdin: {
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server.browser';
      import { PriceCalculator, Field, VatReferenceTable, ChartPaymentMethods } from './src/app/components/PriceCalculator';
      export const renderCalculator = () => renderToStaticMarkup(React.createElement(PriceCalculator));
      export const renderVatTable = () => renderToStaticMarkup(React.createElement(VatReferenceTable));
      export const paymentMethodButtons = (props) => ChartPaymentMethods(props).props.children[1].props.children;
      export const renderPaymentMethods = (props) => renderToStaticMarkup(React.createElement(ChartPaymentMethods, props));
      export const fieldInput = (props) => Field(props).props.children[1].props.children[0];
    `,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    loader: 'tsx',
  },
  bundle: true, write: false, platform: 'browser', format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const { renderCalculator, renderVatTable, fieldInput, paymentMethodButtons, renderPaymentMethods } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

const visibleGuideText = (html) => html.replace(/<output hidden[\s\S]*?<\/output>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('VAT reference contains every amount from the supplied table without gaps', () => {
  const html = renderVatTable();
  const rows = [...html.matchAll(/<tr><td>([\d.]+)<\/td><td>([\d.]+)<\/td><\/tr>/g)].map((row) => [Number(row[1]), Number(row[2])]);
  assert.equal(rows.length, 91);
  assert.equal(rows[0][0], 10);
  assert.equal(rows.at(-1)[0], 100);
  assert.ok(rows.every(([before], index) => index === 0 || before === rows[index - 1][0] + 1));
  const prices = new Map(rows);
  for (const [before, after] of [[10, 11], [13, 14.3], [45, 49.5], [50, 55], [51, 56.1], [61, 67.1], [99, 108.9], [100, 110]]) {
    assert.equal(prices.get(before), after);
  }
});

test('actual field handlers preserve clearing, decimal editing and replacement without a forced zero', () => {
  const edits = [];
  const input = fieldInput({ label: '금액', value: '12', onChange: value => edits.push(value) });
  let selected = false;
  input.props.onFocus({ currentTarget: { select() { selected = true; } } });
  assert.ok(selected);
  for (const value of ['', '0', '0.', '0.5', '', '9', '9.', '9.9', '009.9', 'abc']) input.props.onChange({ currentTarget: { value } });
  assert.deepEqual(edits, ['', '0', '0.', '0.5', '', '9', '9.', '9.9', '9.9']);
  assert.equal(calculatorNumber('9.9'), 9.9);
  assert.equal(calculatorNumber('.'), 0);
  assert.equal(normalizeCalculatorInput('1.5', true), null);
  assert.equal(normalizeCalculatorInput('05', true), '5');
});

test('payment buttons select exactly one method and can switch through card, cash, transfer and mixed', () => {
  let method = '';
  const onChange = value => { method = value; };
  for (const [index, expected] of ['card', 'cash', 'transfer', 'mixed'].entries()) {
    const buttons = paymentMethodButtons({ method, onChange });
    assert.equal(buttons[index].props.type, 'button');
    buttons[index].props.onClick();
    assert.equal(method, expected);
    const updated = paymentMethodButtons({ method, onChange });
    assert.deepEqual(updated.map(button => button.props['aria-pressed']), updated.map((_, i) => i === index));
    const html = renderPaymentMethods({ method, onChange });
    assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
    assert.doesNotMatch(html, /disabled/);
  }
});

test('calculator opens on the general tab with only two menus', () => {
  const html = renderCalculator();
  assert.equal((html.match(/pc-mode-tabs/g) ?? []).length, 1);
  assert.ok(html.includes('일반 금액 계산'));
  assert.ok(html.includes('선불권 P'));
  for (const old of ['정가 · 할인가</button>', '>부가세</button>', '>할인율</button>']) assert.ok(!html.includes(old));
});
