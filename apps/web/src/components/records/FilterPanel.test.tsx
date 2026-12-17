import { fireEvent, render, screen } from '@testing-library/react';
import { FilterPanel, filterSpecs } from './FilterPanel';
import type { CustomField, FieldMeta, ModuleMeta } from '@/lib/types';

const f = (over: Partial<FieldMeta>): FieldMeta => ({
  name: 'x', label: 'X', type: 'text', section: 'Info', required: false, readOnly: false,
  list: true, filterable: true, sortable: true, ...over,
});

const meta = {
  module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads',
  titleFields: ['name'], sections: ['Info'], defaultSort: '-createdAt',
  fields: [
    f({ name: 'company', label: 'Company' }),
    f({ name: 'leadStatus', label: 'Lead status', type: 'picklist', options: ['New', 'Contacted', 'Junk lead'] }),
    f({ name: 'annualRevenue', label: 'Annual revenue', type: 'currency' }),
    f({ name: 'description', label: 'Description', filterable: false }),
    f({ name: 'entityId', label: 'Entity', type: 'lookup', lookup: { module: 'ISSUING_ENTITY', path: null, relation: 'entity' } }),
  ],
  customFields: [
    { apiName: 'cf_budget', label: 'Budget', type: 'CURRENCY' },
    { apiName: 'cf_score', label: 'Score', type: 'FORMULA' },
  ] as unknown as CustomField[],
  related: [], features: {},
  can: { view: true, create: true, edit: true, delete: true, import: false, export: false },
} satisfies ModuleMeta;

describe('FilterPanel', () => {
  it('offers filterable fields and searchable lookups only', () => {
    expect(filterSpecs(meta).map((s) => s.key)).toEqual(['company', 'leadStatus', 'annualRevenue', 'customFields.cf_budget']);
  });

  it('turns ticked fields into conditions', () => {
    const onApply = vi.fn();
    render(<FilterPanel meta={meta} value={[]} onApply={onApply} />);
    fireEvent.click(screen.getByLabelText('Company'));
    fireEvent.change(screen.getByLabelText('Company', { selector: 'input:not([type=checkbox])' }), { target: { value: ' Acme ' } });
    fireEvent.click(screen.getByLabelText('Lead status'));
    fireEvent.click(screen.getByLabelText('Contacted'));
    fireEvent.click(screen.getByLabelText('Budget'));
    fireEvent.change(screen.getByLabelText('Budget condition'), { target: { value: 'gt' } });
    fireEvent.change(screen.getByLabelText('Budget', { selector: 'input:not([type=checkbox])' }), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    expect(onApply).toHaveBeenCalledWith([
      { field: 'company', op: 'contains', value: 'Acme' },
      { field: 'leadStatus', op: 'in', value: ['Contacted'] },
      { field: 'customFields.cf_budget', op: 'gt', value: '5000' },
    ]);
    // Custom fields cannot test for empty values.
    expect(screen.getByLabelText('Budget condition').textContent).not.toMatch(/empty/);
  });

  it('shows applied conditions and clears them', () => {
    const onApply = vi.fn();
    render(<FilterPanel meta={meta} value={[{ field: 'leadStatus', op: 'in', value: ['New'] }]} onApply={onApply} />);
    expect(screen.getByLabelText('New')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onApply).toHaveBeenCalledWith([]);
    expect(screen.getByLabelText('Lead status')).not.toBeChecked();
  });
});
