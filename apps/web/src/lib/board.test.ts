import { describe, expect, it } from 'vitest';
import { boardMove } from './board';

describe('boardMove', () => {
  it('changes a plain status with a PATCH', () => {
    expect(boardMove('QUOTE', 'Draft', 'Sent')).toEqual({ kind: 'patch' });
    expect(boardMove('LEAD', 'New', 'Contacted')).toEqual({ kind: 'patch' });
    expect(boardMove('PURCHASE_ORDER', 'Draft', 'Issued')).toEqual({ kind: 'patch' });
  });

  it('opens the record for moves with their own flow', () => {
    expect(boardMove('LEAD', 'Contacted', 'Converted')).toMatchObject({ kind: 'open', action: 'convert' });
    expect(boardMove('SALES_ORDER', 'Confirmed', 'Delivered')).toMatchObject({ kind: 'open', action: 'deliver' });
    expect(boardMove('PURCHASE_ORDER', 'Issued', 'Received')).toMatchObject({ kind: 'open', action: 'receive' });
    expect(boardMove('INVOICE', 'Draft', 'Issued')).toMatchObject({ kind: 'open', action: 'issue' });
    expect(boardMove('INVOICE', 'Paid', 'Cancelled')).toMatchObject({ kind: 'open', action: 'cancel' });
  });

  it('runs payment steps on an invoice and refuses moves it cannot make', () => {
    expect(boardMove('INVOICE', 'Issued', 'Paid')).toEqual({ kind: 'post', path: 'confirm-payment' });
    expect(boardMove('INVOICE', 'Paid', 'Issued')).toEqual({ kind: 'post', path: 'mark-unpaid' });
    expect(boardMove('INVOICE', 'Draft', 'Paid').kind).toBe('blocked');
    expect(boardMove('INVOICE', 'Issued', 'Draft').kind).toBe('blocked');
    expect(boardMove('INVOICE', 'Cancelled', 'Issued').kind).toBe('blocked');
    expect(boardMove('LEAD', 'Converted', 'New').kind).toBe('blocked');
  });

  it('finalises and converts a proforma through its own flows', () => {
    expect(boardMove('INVOICE', 'Draft', 'Sent')).toMatchObject({ kind: 'open', action: 'issue' });
    expect(boardMove('INVOICE', 'Sent', 'Converted')).toMatchObject({ kind: 'open', action: 'convertProforma' });
    expect(boardMove('INVOICE', 'Converted', 'Sent').kind).toBe('blocked');
  });
});
