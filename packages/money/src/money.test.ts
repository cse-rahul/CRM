import { describe, expect, it } from 'vitest';
import {
  Decimal, dec, round, toAmountString, sum, percentOf, isZero,
  formatINR, groupIndian, integerToWords, amountInWords, inr,
} from './index.js';

describe('dec', () => {
  it('accepts strings, integers and Decimals', () => {
    expect(dec('16438.36').toFixed(2)).toBe('16438.36');
    expect(dec(' -5 ').toString()).toBe('-5');
    expect(dec(12000).toString()).toBe('12000');
    expect(dec(new Decimal('1.5')).toString()).toBe('1.5');
  });
  it('refuses floats and junk', () => {
    expect(() => dec(0.1)).toThrow(TypeError);
    expect(() => dec('1e5')).toThrow(TypeError);
    expect(() => dec('abc')).toThrow(TypeError);
  });
});

describe('round', () => {
  it('rounds half up by default, away from zero', () => {
    expect(round('2.345').toFixed(2)).toBe('2.35');
    expect(round('-2.345').toFixed(2)).toBe('-2.35');
    expect(round('1479.4524').toFixed(2)).toBe('1479.45');
  });
  it('supports half even', () => {
    expect(round('2.345', 2, 'HALF_EVEN').toFixed(2)).toBe('2.34');
    expect(round('2.355', 2, 'HALF_EVEN').toFixed(2)).toBe('2.36');
  });
  it('formats the API amount string', () => {
    expect(toAmountString('16438.356164')).toBe('16438.36');
    expect(toAmountString('0.005', 'HALF_EVEN')).toBe('0.00');
    expect(toAmountString(7)).toBe('7.00');
  });
});

describe('arithmetic helpers', () => {
  it('sums without float error', () => {
    expect(sum(['0.1', '0.2']).toString()).toBe('0.3');
    expect(sum([]).toString()).toBe('0');
  });
  it('takes a percentage', () => {
    expect(percentOf('16438.36', '9').toString()).toBe('1479.4524');
  });
  it('detects zero', () => {
    expect(isZero('0.00')).toBe(true);
    expect(isZero('0.01')).toBe(false);
  });
});

describe('formatINR', () => {
  it('groups in lakhs and crores', () => {
    expect(formatINR('12345678.5')).toBe('₹1,23,45,678.50');
    expect(formatINR('19397.26')).toBe('₹19,397.26');
    expect(formatINR('999')).toBe('₹999.00');
    expect(formatINR('100000', { symbol: false })).toBe('1,00,000.00');
    expect(formatINR('-16438.36')).toBe('-₹16,438.36');
    expect(formatINR('-0.001')).toBe('₹0.00');
    expect(inr('1234')).toBe('₹1,234.00');
  });
  it('groupIndian handles short and long numbers', () => {
    expect(groupIndian('12')).toBe('12');
    expect(groupIndian('1234567890')).toBe('1,23,45,67,890');
  });
});

describe('amountInWords', () => {
  it('writes rupees and paise', () => {
    expect(amountInWords('123456.78')).toBe(
      'Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only',
    );
    expect(amountInWords('19397.26')).toBe(
      'Rupees Nineteen Thousand Three Hundred Ninety Seven and Twenty Six Paise Only',
    );
  });
  it('handles crores, round numbers, zero and negatives', () => {
    expect(amountInWords('250000000')).toBe('Rupees Twenty Five Crore Only');
    expect(amountInWords('1000000000000')).toBe('Rupees One Lakh Crore Only');
    expect(amountInWords('0.50')).toBe('Rupees Zero and Fifty Paise Only');
    expect(amountInWords('-110')).toBe('Minus Rupees One Hundred Ten Only');
    expect(amountInWords('-0.001')).toBe('Rupees Zero Only');
    expect(integerToWords(20n)).toBe('Twenty');
    expect(integerToWords(1_00_00_101n)).toBe('One Crore One Hundred One');
  });
});
