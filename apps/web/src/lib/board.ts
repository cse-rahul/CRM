/**
 * What dropping a card in another status column does. Plain changes are a PATCH of the status field; moves that
 * have their own flow (issuing an invoice, cancelling it, delivering an order, receiving goods, converting a lead)
 * open the record with that flow, so the board never skips its checks. The server still has the last word.
 */
export type BoardMove =
  | { kind: 'patch' }
  | { kind: 'post'; path: 'confirm-payment' | 'mark-unpaid' }
  | { kind: 'open'; action: 'convert' | 'issue' | 'cancel' | 'deliver' | 'receive' | 'convertProforma'; message: string }
  | { kind: 'blocked'; reason: string };

export function boardMove(module: string, from: string, to: string): BoardMove {
  if (from === to) return { kind: 'blocked', reason: 'Already here' };
  switch (module) {
    case 'LEAD':
      if (from === 'Converted') return { kind: 'blocked', reason: 'A converted lead stays converted' };
      if (to === 'Converted') return { kind: 'open', action: 'convert', message: 'Converting makes the account, contact and deal' };
      return { kind: 'patch' };
    case 'SALES_ORDER':
      if (to === 'Delivered') return { kind: 'open', action: 'deliver', message: 'Delivering takes the goods out of stock' };
      return { kind: 'patch' };
    case 'PURCHASE_ORDER':
      if (to === 'Partially received' || to === 'Received') return { kind: 'open', action: 'receive', message: 'Receiving puts the goods into stock' };
      return { kind: 'patch' };
    case 'INVOICE':
      if (from === 'Cancelled') return { kind: 'blocked', reason: 'A cancelled invoice stays cancelled' };
      if (to === 'Cancelled') return { kind: 'open', action: 'cancel', message: 'Cancelling asks for a reason' };
      if (from === 'Draft' && to === 'Sent') return { kind: 'open', action: 'issue', message: 'Finalising numbers the proforma' };
      if (from === 'Sent' && to === 'Converted') return { kind: 'open', action: 'convertProforma', message: 'Converting makes the tax invoice' };
      if (from === 'Draft' && to === 'Issued') return { kind: 'open', action: 'issue', message: 'Issuing numbers the invoice and checks stock' };
      if (from === 'Issued' && to === 'Paid') return { kind: 'post', path: 'confirm-payment' };
      if (from === 'Paid' && to === 'Issued') return { kind: 'post', path: 'mark-unpaid' };
      return { kind: 'blocked', reason: 'An invoice goes Draft → Issued → Paid; a proforma Draft → Sent → Converted' };
    default:
      return { kind: 'patch' };
  }
}
