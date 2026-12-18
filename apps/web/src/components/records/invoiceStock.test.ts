import { describe, expect, it } from 'vitest';
import { shipBody, shipReady, type InvoiceStock } from './features';

const stock: InvoiceStock = {
  mode: 'INVOICE', salesOrderId: 'so-1', warehouse: null, serials: [],
  toShip: [
    { lineId: 'l1', productId: 'p1', product: 'Router', description: 'Router', quantity: '2.000', trackSerial: true },
    { lineId: 'l2', productId: 'p2', product: 'Cord', description: 'Cord', quantity: '6.000', trackSerial: false },
  ],
};

describe('stock out on issue', () => {
  it('waits for exactly the quantity of serials on tracked lines', () => {
    expect(shipReady(stock, { warehouseId: '', serials: {} })).toBe(false);
    expect(shipReady(stock, { warehouseId: '', serials: { l1: ['A', 'A'] } })).toBe(false);
    expect(shipReady(stock, { warehouseId: '', serials: { l1: ['A', 'B'] } })).toBe(true);
    expect(shipReady(undefined, { warehouseId: '', serials: {} })).toBe(true);
  });

  it('sends the warehouse and serials only when goods go out', () => {
    expect(shipBody(stock, { warehouseId: 'w1', serials: { l1: ['A', 'B'] } })).toEqual({
      warehouseId: 'w1', lines: [{ lineId: 'l1', serials: ['A', 'B'] }, { lineId: 'l2' }],
    });
    expect(shipBody({ ...stock, mode: 'DELIVERY', toShip: [] }, { warehouseId: 'w1', serials: {} })).toEqual({});
  });
});
