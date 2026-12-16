export type HsnSacKind = 'HSN' | 'SAC';

export type HsnCheck = { valid: true; kind: HsnSacKind; code: string } | { valid: false; error: string };

/**
 * HSN (goods): 4, 6 or 8 digits. SAC (services): 6 digits starting with 99.
 * isGoods tells which one the product must carry.
 */
export function validateHsnSac(code: string | null | undefined, isGoods: boolean): HsnCheck {
  const c = (code ?? '').trim();
  if (!c) return { valid: false, error: 'HSN/SAC code is required' };
  if (!/^\d+$/.test(c)) return { valid: false, error: 'HSN/SAC code must contain digits only' };
  if (isGoods) {
    if (c.startsWith('99')) return { valid: false, error: 'Goods need an HSN code, not a SAC (99xxxx)' };
    if (![4, 6, 8].includes(c.length)) return { valid: false, error: 'HSN code must have 4, 6 or 8 digits' };
    return { valid: true, kind: 'HSN', code: c };
  }
  if (c.length !== 6 || !c.startsWith('99')) {
    return { valid: false, error: 'SAC code must have 6 digits and start with 99' };
  }
  return { valid: true, kind: 'SAC', code: c };
}
