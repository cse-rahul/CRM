import { describe, expect, it } from 'vitest';
import { sectionColumns } from './layout';

describe('sectionColumns', () => {
  it('puts fields in their column by layout position, and fills the rest left, right, left', () => {
    expect(sectionColumns([
      { item: 'erp', at: { column: 1, position: 1 } },
      { item: 'name', at: { column: 0, position: 0 } },
      { item: 'phone', at: { column: 0, position: 2 } },
    ])).toEqual([['name', 'phone'], ['erp']]);
    expect(sectionColumns([{ item: 'a', at: {} }, { item: 'b', at: {} }, { item: 'c', at: {} }])).toEqual([['a', 'c'], ['b']]);
  });
});
