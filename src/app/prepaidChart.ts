import { formatWonAmount, type PrepaidResult } from './prepaid.ts';

// 차트 입력용 문구. 계산 결과(PrepaidResult) 하나만 보고 만들어서 화면 금액과 항상 같다.
// 2026-12-09 사용자 손글씨대로(1P = 1만원):
//   선 400만원 (400P 카OK 무3)      ← 선불권 추가 구매일 때만(기존 잔액만 쓰면 이 줄 없음), 결제수단·할부는 고른 대로
//   [프로그램] 티켓팅 -84.15P
//   차액 359.85P                    ← 0이면 「차액 0P · 사용완료」
export type ChartPaymentMethod = '' | 'card' | 'cash' | 'transfer' | 'mixed';
export type ChartTone = 'red' | 'black' | 'blue';
export interface ChartPart { text: string; tone: ChartTone }
export const chartColors: Record<ChartTone, string> = { red: '#c52222', black: '#111111', blue: '#2168ce' };
export const chartPaymentLabels: Record<Exclude<ChartPaymentMethod, ''>, string> = { card: '카드', cash: '현금', transfer: '계좌이체', mixed: '복합' };
// 차트에 적는 결제 표기(카드는 '카OK', 무이자 할부면 뒤에 '무N')
export const chartPayText = (method: ChartPaymentMethod, months = 0) =>
  !method ? '' : method === 'card' ? `카OK${months > 1 ? ` 무${months}` : ''}` : chartPaymentLabels[method];
export const INSTALLMENTS = [0, 2, 3, 4, 5, 6];
export interface ChartContext {
  subject: string;
  program: string;
  familyShared: boolean;
  owner: string;
}
export const emptyChartContext: ChartContext = { subject: '', program: '', familyShared: false, owner: '' };
// 원 → P(만원), 소수 넷째 자리까지 그대로(84.15P)
export const toPoint = (won: number) => `${(Math.max(0, Math.round(won)) / 10000).toLocaleString('ko-KR', { maximumFractionDigits: 4 })}P`;

export function createPrepaidChart(result: PrepaidResult, method: ChartPaymentMethod, context: ChartContext = emptyChartContext, months = 0) {
  if (!result.ready) return null;
  const won = formatWonAmount;
  const payText = chartPayText(method, months);
  const lines: ChartPart[][] = [];
  const isPurchase = result.mode === 'purchase';
  if (isPurchase) lines.push([{ text: `선 ${result.tier}만원 (${[`${result.tier}P`, payText].filter(Boolean).join(' ')})`, tone: 'red' }]);

  const subject = context.subject.trim(), program = context.program.trim(), owner = context.owner.trim();
  if (context.familyShared && owner) lines.push([{ text: `선불권 보유자: ${owner}`, tone: 'black' }]);
  if (subject) lines.push([{ text: subject, tone: 'black' }]);
  lines.push([{ text: `${program ? `${program} ` : ''}티켓팅 -${toPoint(result.deducted)}`, tone: 'black' }]);

  // 예약금·기존 잔액만 쓸 때 오늘 더 받은 돈은 원으로(구매 결제는 첫 줄에 있으니 따로 안 적음)
  const parts: string[] = [];
  if (result.deposit > 0) parts.push(`예약금 ${won(result.deposit)}`);
  if (!isPurchase && result.collected > 0) parts.push(`추가 수납 ${won(result.collected)}${payText ? ` (${payText})` : ''}`);
  if (parts.length) lines.push([{ text: parts.join(' · '), tone: 'black' }]);

  if (result.receivable > 0) lines.push([{ text: `미수금 ${won(result.receivable)}`, tone: 'red' }]);
  if (result.shortfall > 0) lines.push([{ text: `시술비 부족분 ${won(result.shortfall)}`, tone: 'red' }]);
  if (result.overpaid > 0) lines.push([{ text: `초과 수납 ${won(result.overpaid)}`, tone: 'blue' }]);

  if (result.remaining > 0) lines.push([{ text: `차액 ${toPoint(result.remaining)}`, tone: 'blue' }]);
  else lines.push([{ text: result.isUsageComplete ? '차액 0P · 사용완료' : '차액 0P', tone: 'red' }]);

  const needsPaymentMethod = result.collected > 0;
  const familyReady = !context.familyShared || (!!subject && !!owner);
  return { lines, needsPaymentMethod, familyReady, canCopy: (!needsPaymentMethod || !!method) && familyReady };
}

export function chartClipboardContent(lines: ChartPart[][]) {
  const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  return {
    text: lines.map(line => line.map(part => part.text).join('')).join('\n'),
    html: `<div>${lines.map(line => `<div>${line.map(part => `<span style="color:${chartColors[part.tone]}">${escape(part.text)}</span>`).join('')}</div>`).join('')}</div>`,
  };
}

export async function copyChartContent(content: { text: string; html: string }): Promise<'rich' | 'plain' | false> {
  // Both formats are written in the click gesture so supporting chart editors
  // receive colors and plain-text editors receive exactly the same wording.
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([content.text], { type: 'text/plain' }),
        'text/html': new Blob([content.html], { type: 'text/html' }),
      })]);
      return 'rich';
    }
  } catch { /* Some browsers permit plain text only. */ }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content.text);
      return 'plain';
    }
  } catch { /* Older browsers use the selected text fallback below. */ }
  const focused = document.activeElement as HTMLElement | null;
  const textarea = document.createElement('textarea');
  textarea.value = content.text;
  textarea.readOnly = true;
  textarea.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
  (document.querySelector('dialog[open]') ?? document.body).appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, content.text.length);
    return document.execCommand('copy') ? 'plain' : false;
  } finally {
    textarea.remove();
    focused?.focus({ preventScroll: true });
  }
}
