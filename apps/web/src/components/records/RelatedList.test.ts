import { describe, expect, it } from 'vitest';
import type { FieldMeta, RecordRow } from '@/lib/types';
import { relatedNewParams } from './RelatedList';

const lookup = (name: string, module: string, relation: string) => ({ name, label: name, type: 'lookup', lookup: { module, relation } }) as unknown as FieldMeta;
const QUOTE_FIELDS = [
  lookup('dealId', 'DEAL', 'deal'), lookup('accountId', 'ACCOUNT', 'account'), lookup('contactId', 'CONTACT', 'contact'),
  lookup('ownerId', 'USER', 'owner'), { name: 'subject', label: 'Subject', type: 'text' } as FieldMeta,
];

describe('relatedNewParams', () => {
  it("fills a new quote from a deal with the deal's account and contact, but not its owner", () => {
    const deal = {
      id: 'd1', accountId: 'a1', account: { id: 'a1', name: 'Nokia' }, contactId: 'c1', contact: { id: 'c1', name: 'Atish Singh' },
      ownerId: 'u9', owner: { id: 'u9', name: 'Someone' },
    } as unknown as RecordRow;
    expect(Object.fromEntries(relatedNewParams(QUOTE_FIELDS, 'dealId', 'd1', 'Nokia deal', deal))).toEqual({
      dealId: 'd1', dealId__text: 'Nokia deal', accountId: 'a1', accountId__text: 'Nokia', contactId: 'c1', contactId__text: 'Atish Singh',
    });
  });

  it('skips empty lookups', () => {
    const deal = { id: 'd1', accountId: 'a1', account: { id: 'a1', name: 'Nokia' }, contactId: null, contact: null } as unknown as RecordRow;
    expect([...relatedNewParams(QUOTE_FIELDS, 'dealId', 'd1', 'Nokia deal', deal).keys()]).toEqual(['dealId', 'dealId__text', 'accountId', 'accountId__text']);
  });
});
