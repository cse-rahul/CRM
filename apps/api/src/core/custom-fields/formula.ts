import { Decimal } from '@crm/money';

/**
 * A small, safe formula language for FORMULA custom fields. No eval: expressions are parsed into a tree.
 *
 *   number      1, 2.5
 *   field       quantity, creditLimit
 *   operators   + - * /  and parentheses, unary minus
 *   functions   ROUND(x) ROUND(x, places)  ABS(x)  MIN(a, b, …)  MAX(a, b, …)
 *
 * All arithmetic is decimal. A missing field value or a division by zero makes the result empty (null).
 */
export type Node =
  | { kind: 'num'; value: Decimal }
  | { kind: 'ref'; name: string }
  | { kind: 'neg'; arg: Node }
  | { kind: 'bin'; op: '+' | '-' | '*' | '/'; left: Node; right: Node }
  | { kind: 'call'; fn: 'ROUND' | 'ABS' | 'MIN' | 'MAX'; args: Node[] };

export class FormulaError extends Error {}

type Token = { t: 'num' | 'id' | 'op' | '(' | ')' | ','; v: string; at: number };

const FUNCTIONS = { ROUND: [1, 2], ABS: [1, 1], MIN: [1, 20], MAX: [1, 20] } as const;
const MAX_LENGTH = 500;
const MAX_DEPTH = 30;

function tokenize(src: string): Token[] {
  if (src.length > MAX_LENGTH) throw new FormulaError(`Formula is longer than ${MAX_LENGTH} characters`);
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    const num = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (num) { out.push({ t: 'num', v: num[0], at: i }); i += num[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) { out.push({ t: 'id', v: id[0], at: i }); i += id[0].length; continue; }
    if ('+-*/'.includes(c)) { out.push({ t: 'op', v: c, at: i }); i++; continue; }
    if (c === '(' || c === ')' || c === ',') { out.push({ t: c, v: c, at: i }); i++; continue; }
    throw new FormulaError(`Unexpected "${c}" at position ${i + 1}`);
  }
  return out;
}

export function parseFormula(src: string): Node {
  const tokens = tokenize(src);
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const expect = (t: Token['t'], v?: string) => {
    const tok = tokens[pos];
    if (!tok || tok.t !== t || (v && tok.v !== v)) {
      throw new FormulaError(tok ? `Unexpected "${tok.v}" at position ${tok.at + 1}` : 'Formula ends too early');
    }
    pos++;
    return tok;
  };
  const enter = () => { if (++depth > MAX_DEPTH) throw new FormulaError('Formula is nested too deeply'); };

  function expr(): Node {
    enter();
    let left = term();
    while (peek()?.t === 'op' && (peek()!.v === '+' || peek()!.v === '-')) {
      const op = tokens[pos++]!.v as '+' | '-';
      left = { kind: 'bin', op, left, right: term() };
    }
    depth--;
    return left;
  }
  function term(): Node {
    let left = factor();
    while (peek()?.t === 'op' && (peek()!.v === '*' || peek()!.v === '/')) {
      const op = tokens[pos++]!.v as '*' | '/';
      left = { kind: 'bin', op, left, right: factor() };
    }
    return left;
  }
  function factor(): Node {
    const tok = peek();
    if (!tok) throw new FormulaError('Formula ends too early');
    if (tok.t === 'op' && tok.v === '-') { pos++; enter(); const arg = factor(); depth--; return { kind: 'neg', arg }; }
    if (tok.t === 'num') { pos++; return { kind: 'num', value: new Decimal(tok.v) }; }
    if (tok.t === '(') { pos++; const e = expr(); expect(')'); return e; }
    if (tok.t === 'id') {
      pos++;
      if (peek()?.t !== '(') return { kind: 'ref', name: tok.v };
      const fn = tok.v.toUpperCase();
      if (!(fn in FUNCTIONS)) throw new FormulaError(`Unknown function ${tok.v}`);
      pos++;
      const args: Node[] = [];
      if (peek()?.t !== ')') {
        args.push(expr());
        while (peek()?.t === ',') { pos++; args.push(expr()); }
      }
      expect(')');
      const [min, max] = FUNCTIONS[fn as keyof typeof FUNCTIONS];
      if (args.length < min || args.length > max) throw new FormulaError(`${fn} takes ${min === max ? min : `${min} to ${max}`} argument(s)`);
      return { kind: 'call', fn: fn as keyof typeof FUNCTIONS, args };
    }
    throw new FormulaError(`Unexpected "${tok.v}" at position ${tok.at + 1}`);
  }

  if (!tokens.length) throw new FormulaError('Formula is empty');
  const tree = expr();
  if (pos < tokens.length) throw new FormulaError(`Unexpected "${tokens[pos]!.v}" at position ${tokens[pos]!.at + 1}`);
  return tree;
}

export function referencedNames(node: Node, out = new Set<string>()): Set<string> {
  switch (node.kind) {
    case 'ref': out.add(node.name); break;
    case 'neg': referencedNames(node.arg, out); break;
    case 'bin': referencedNames(node.left, out); referencedNames(node.right, out); break;
    case 'call': node.args.forEach((a) => referencedNames(a, out)); break;
    case 'num': break;
  }
  return out;
}

export function evaluate(node: Node, lookup: (name: string) => Decimal | null): Decimal | null {
  switch (node.kind) {
    case 'num': return node.value;
    case 'ref': return lookup(node.name);
    case 'neg': { const v = evaluate(node.arg, lookup); return v && v.negated(); }
    case 'bin': {
      const l = evaluate(node.left, lookup);
      const r = evaluate(node.right, lookup);
      if (!l || !r) return null;
      if (node.op === '+') return l.plus(r);
      if (node.op === '-') return l.minus(r);
      if (node.op === '*') return l.times(r);
      return r.isZero() ? null : l.dividedBy(r);
    }
    case 'call': {
      const args = node.args.map((a) => evaluate(a, lookup));
      if (args.some((a) => !a)) return null;
      const vals = args as Decimal[];
      if (node.fn === 'ABS') return vals[0]!.abs();
      if (node.fn === 'MIN') return Decimal.min(...vals);
      if (node.fn === 'MAX') return Decimal.max(...vals);
      const places = vals[1] ? vals[1].toNumber() : 0;
      if (!Number.isInteger(places) || places < 0 || places > 10) return null;
      return vals[0]!.toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
    }
  }
}
