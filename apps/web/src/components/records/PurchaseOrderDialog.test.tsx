import { buildOrders, initialPicks, type PlanLine } from './PurchaseOrderDialog';

const line = (over: Partial<PlanLine>): PlanLine => ({
  lineId: 'l1', productId: 'p1', product: 'Laptop', description: 'Laptop', unit: null, isService: false,
  quantity: '5', ordered: '0', remaining: '5', salePrice: '81000.00', vendor: null, vendorPrices: [], purchasePrice: null, ...over,
});

describe('purchase order planning', () => {
  it('starts from the preferred vendor and the last price paid to it', () => {
    const lines = [
      line({ lineId: 'a', vendor: { id: 'dell', name: 'Dell', source: 'PREFERRED' }, purchasePrice: '80000.00',
        vendorPrices: [{ vendorId: 'dell', vendorName: 'Dell', unitPrice: '79000.00', poNumber: 'PO-1', poDate: '2026-11-01' }] }),
      line({ lineId: 'b', remaining: '0' }),
      line({ lineId: 'c', productId: null, purchasePrice: '10.00' }),
    ];
    const picks = initialPicks(lines);
    expect(picks.a).toMatchObject({ selected: true, quantity: '5', vendorId: 'dell', unitPrice: '79000.00', priceNote: 'Last bought at this price on PO-1' });
    expect(picks.b!.selected).toBe(false);
    expect(picks.c).toMatchObject({ selected: false, unitPrice: '10.00', priceNote: 'Product purchase price' });
  });

  it('groups lines by vendor and names what is missing', () => {
    const lines = [line({ lineId: 'a' }), line({ lineId: 'b' }), line({ lineId: 'c' }), line({ lineId: 'd', remaining: '2' })];
    const pick = (vendorId: string | null, quantity = '1', unitPrice = '100') => ({ selected: true, quantity, vendorId, vendorName: vendorId ?? '', unitPrice, priceNote: null });
    const { errors, orders } = buildOrders(lines, { a: pick('dell', '2'), b: pick('ingram'), c: pick('dell'), d: pick(null, '3') });
    expect(orders.map((o) => [o.vendorId, o.lines.map((l) => l.lineId), o.total])).toEqual([['dell', ['a', 'c'], 300], ['ingram', ['b'], 100]]);
    expect(errors).toEqual({ d: 'Only 2 left to buy' });
    expect(buildOrders([line({ lineId: 'x' })], { x: pick(null) }).errors).toEqual({ x: 'Choose a vendor' });
    expect(buildOrders([line({ lineId: 'x' })], { x: pick('v', '1', '') }).errors).toEqual({ x: 'Enter the purchase price' });
  });
});
