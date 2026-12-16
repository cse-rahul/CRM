import { dec, round, type DecimalInput } from './decimal.js';

/**
 * Indian digit grouping: the last three digits, then pairs.
 * formatINR('12345678.5') → '₹1,23,45,678.50'
 */
export function formatINR(value: DecimalInput, options: { symbol?: boolean } = {}): string {
  const symbol = options.symbol ?? true;
  const rounded = round(value, 2);
  const negative = rounded.isNegative() && !rounded.isZero();
  const [intPart, fraction] = rounded.abs().toFixed(2).split('.') as [string, string];
  const grouped = groupIndian(intPart);
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${grouped}.${fraction}`;
}

export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const pairs = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${pairs},${last3}`;
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  const o = ONES[n % 10]!;
  return o ? `${t} ${o}` : t;
}

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} Hundred`);
  if (r) parts.push(below100(r));
  return parts.join(' ');
}

/** Words for a whole number using crore / lakh / thousand. Works for any size (crores repeat). */
export function integerToWords(n: bigint): string {
  if (n === 0n) return 'Zero';
  const parts: string[] = [];
  const crore = n / 10_000_000n;
  let rest = n % 10_000_000n;
  if (crore > 0n) parts.push(`${integerToWords(crore)} Crore`);
  const lakh = Number(rest / 100_000n);
  rest %= 100_000n;
  const thousand = Number(rest / 1_000n);
  const units = Number(rest % 1_000n);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (units) parts.push(below1000(units));
  return parts.join(' ');
}

/**
 * Amount in words as printed on Indian invoices.
 * amountInWords('123456.78') → 'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only'
 */
export function amountInWords(value: DecimalInput): string {
  const rounded = round(value, 2);
  const negative = rounded.isNegative() && !rounded.isZero();
  const [intPart, fraction] = rounded.abs().toFixed(2).split('.') as [string, string];
  const rupees = BigInt(intPart);
  const paise = Number(fraction);
  let words = `Rupees ${integerToWords(rupees)}`;
  if (paise) words += ` and ${below100(paise)} Paise`;
  return `${negative ? 'Minus ' : ''}${words} Only`;
}

/** Convenience for tests and logs. */
export function inr(value: DecimalInput): string {
  return formatINR(dec(value));
}
