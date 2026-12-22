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

  it('offers relative date ranges and keeps them relative', () => {
    const dated = { ...meta, fields: [...meta.fields, f({ name: 'createdAt', label: 'Created', type: 'datetime' }), f({ name: 'closingDate', label: 'Closing date', type: 'date' })], customFields: [] };
    const onApply = vi.fn();
    render(<FilterPanel meta={dated} value={[]} onApply={onApply} />);
    fireEvent.click(screen.getByLabelText('Created'));
    expect(screen.getByLabelText('Created period')).toHaveValue('today');
    fireEvent.change(screen.getByLabelText('Created period'), { target: { value: 'thisMonth' } });
    fireEvent.click(screen.getByLabelText('Closing date'));
    fireEvent.change(screen.getByLabelText('Closing date condition'), { target: { value: 'between' } });
    fireEvent.change(screen.getByLabelText('Closing date from'), { target: { value: '2026-12-31' } });
    fireEvent.change(screen.getByLabelText('Closing date to'), { target: { value: '2026-04-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    expect(onApply).toHaveBeenLastCalledWith([
      { field: 'createdAt', op: 'period', value: 'thisMonth' },
      { field: 'closingDate', op: 'between', value: ['2026-04-01', '2026-12-31'] },
    ]);
    fireEvent.change(screen.getByLabelText('Created condition'), { target: { value: 'lastDays' } });
    expect(screen.getByLabelText('Created days')).toHaveValue('30');
    fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    expect(onApply.mock.lastCall![0][0]).toEqual({ field: 'createdAt', op: 'lastDays', value: 30 });
  });

  it('reopens saved relative filters as they were', () => {
    const dated = { ...meta, fields: [...meta.fields, f({ name: 'createdAt', label: 'Created', type: 'datetime' })], customFields: [] };
    render(<FilterPanel meta={dated} value={[{ field: 'createdAt', op: 'period', value: 'lastFinancialYear' }]} onApply={vi.fn()} />);
    expect(screen.getByLabelText('Created period')).toHaveValue('lastFinancialYear');
  });
});
