import { Decimal } from '@crm/money';
import { evaluate, FormulaError, parseFormula, referencedNames } from './formula';

const run = (src: string, vars: Record<string, string | null> = {}) => {
  const v = evaluate(parseFormula(src), (n) => (vars[n] == null ? null : new Decimal(vars[n]!)));
  return v === null ? null : v.toString();
};

describe('formula', () => {
  it('does decimal arithmetic with precedence and parentheses', () => {
    expect(run('1 + 2 * 3')).toBe('7');
    expect(run('(1 + 2) * 3')).toBe('9');
    expect(run('0.1 + 0.2')).toBe('0.3');
    expect(run('10 / 4')).toBe('2.5');
    expect(run('-3 + 5')).toBe('2');
    expect(run('2 - -3')).toBe('5');
  });

  it('reads fields and is empty when one is missing', () => {
    expect(run('seats * price', { seats: '5', price: '12000' })).toBe('60000');
    expect(run('seats * price', { seats: '5', price: null })).toBeNull();
  });

  it('is empty on division by zero', () => {
    expect(run('1 / x', { x: '0' })).toBeNull();
  });

  it('supports ROUND, ABS, MIN, MAX', () => {
    expect(run('ROUND(2.345, 2)')).toBe('2.35');
    expect(run('round(2.5)')).toBe('3');
    expect(run('ABS(-4)')).toBe('4');
    expect(run('MIN(3, 1, 2)')).toBe('1');
    expect(run('MAX(3, 1, 2)')).toBe('3');
    expect(run('ROUND(1.5, 11)')).toBeNull();
    expect(run('ROUND(1.5, x)', { x: null })).toBeNull();
  });

  it('lists referenced names', () => {
    expect([...referencedNames(parseFormula('ROUND(a * (b - c), 2) + -d'))].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it.each([
    ['', 'empty'],
    ['1 +', 'ends too early'],
    ['(1 + 2', 'ends too early'],
    ['1 2', 'Unexpected "2"'],
    ['a; drop table', 'Unexpected ";"'],
    ['FOO(1)', 'Unknown function'],
    ['ROUND(1, 2, 3)', 'takes 1 to 2'],
    ['ABS()', 'takes 1 argument'],
    [')', 'Unexpected ")"'],
    ['x'.repeat(501), 'longer than'],
    ['('.repeat(40) + '1' + ')'.repeat(40), 'nested too deeply'],
  ])('refuses %j', (src, message) => {
    expect(() => parseFormula(src)).toThrow(FormulaError);
    expect(() => parseFormula(src)).toThrow(message);
  });
});
