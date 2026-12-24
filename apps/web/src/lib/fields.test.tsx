import { formatValue, isFieldVisible, lookupText, recordTitle, statusTone } from './fields';
import type { FieldMeta } from './types';

const field = (over: Partial<FieldMeta>): FieldMeta => ({
  name: 'x', label: 'X', type: 'text', section: 'Info', required: false, readOnly: false,
  list: true, filterable: true, sortable: true, ...over,
});

describe('record field formatting', () => {
  it('shows lookup targets by name, number or code', () => {
    expect(lookupText({ id: '1', name: 'Asha Rao' })).toBe('Asha Rao');
    expect(lookupText({ id: '1', number: 'QTMH/2627/00001', subject: 'Renewal' })).toBe('QTMH/2627/00001 · Renewal');
    expect(lookupText(null)).toBe('');
    const owner = field({ name: 'ownerId', type: 'lookup', lookup: { module: 'USER', path: null, relation: 'owner' } });
    expect(formatValue(owner, { ownerId: 'u1', owner: { id: 'u1', name: 'Admin' } })).toBe('Admin');
  });

  it('formats money, percent, dates, states and flags', () => {
    expect(formatValue(field({ type: 'currency' }), { x: '125000.50' })).toMatch(/1,25,000\.50/);
    expect(formatValue(field({ type: 'percent' }), { x: '18.00' })).toBe('18%');
    expect(formatValue(field({ type: 'quantity' }), { x: '2.500' })).toBe('2.5');
    expect(formatValue(field({ type: 'date' }), { x: '2026-12-17' })).toMatch(/17 Dec 2026/);
    expect(formatValue(field({ type: 'state' }), { x: '27' })).toBe('Maharashtra (27)');
    expect(formatValue(field({ type: 'boolean' }), { x: false })).toBe('No');
    expect(formatValue(field({ name: 'customerKind', type: 'picklist' }), { customerKind: 'SEZ' })).toBe('SEZ');
    expect(formatValue(field({ type: 'currency' }), { x: null })).toBe('');
  });

  it('builds titles and status colours', () => {
    expect(recordTitle({ titleFields: ['number', 'subject'] }, { number: null, subject: 'Renewal' })).toBe('Renewal');
    expect(recordTitle({ titleFields: ['name'] }, {})).toBe('Untitled');
    expect(statusTone('Closed won')).toBe('green');
    expect(statusTone('Junk lead')).toBe('red');
    expect(statusTone('Draft')).toBe('brand');
  });
});

describe('web addresses', () => {
  it('opens www. and bare domains as https:// links, never other schemes', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { renderValue } = await import('./fields');
    const { webHref } = await import('./web');
    const site = { name: 'website', label: 'Website', type: 'url', section: 'S' } as Parameters<typeof renderValue>[0];
    render(<>{renderValue(site, { website: 'www.acme.in' })}</>);
    expect(screen.getByRole('link', { name: 'www.acme.in' })).toHaveAttribute('href', 'https://www.acme.in');
    expect(webHref('acme.co.in/pricing')).toBe('https://acme.co.in/pricing');
    expect(webHref('https://acme.in')).toBe('https://acme.in');
    expect(webHref('javascript:alert(1)')).toBeNull();
    expect(webHref('not a site')).toBeNull();
  });
});

describe('isFieldVisible', () => {
  const all = [
    { name: 'category', defaultValue: 'Hardware' },
    { name: 'licencePublisher', visibleWhen: { field: 'category', in: ['Software'] } },
    { name: 'cloudTenantId', visibleWhen: { field: 'licencePublisher', in: ['Microsoft'] } },
  ];
  const tenant = all[2]!;
  it('shows the Microsoft tenant only for Microsoft software', () => {
    expect(isFieldVisible(tenant, { category: 'Software', licencePublisher: 'Microsoft' }, all)).toBe(true);
    expect(isFieldVisible(tenant, { category: 'Software', licencePublisher: 'Adobe' }, all)).toBe(false);
    // The publisher is still set but hidden once the document is hardware: the tenant goes with it.
    expect(isFieldVisible(tenant, { category: 'Hardware', licencePublisher: 'Microsoft' }, all)).toBe(false);
    expect(isFieldVisible(tenant, { licencePublisher: 'Microsoft' }, all)).toBe(false);
  });
});
