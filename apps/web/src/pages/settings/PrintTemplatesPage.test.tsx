import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { TemplateConfig } from '@/components/records/PrintTemplates';
import { ColumnsEditor } from './PrintTemplatesPage';

const CATALOG = [
  { key: 'index', label: '#' }, { key: 'description', label: 'Description' }, { key: 'quantity', label: 'Qty' }, { key: 'unit', label: 'Unit' }, { key: 'total', label: 'Amount' },
];
let last: TemplateConfig['columns'] = [];
function Harness() {
  const [v, setV] = useState<TemplateConfig['columns']>([{ key: 'index', label: '#' }, { key: 'description', label: 'Description' }, { key: 'quantity', label: 'Qty' }]);
  last = v;
  return <ColumnsEditor catalog={CATALOG} value={v} onChange={setV} />;
}

describe('ColumnsEditor', () => {
  it('adds, renames, moves and removes columns, keeping the description', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Amount' }));
    expect(last.map((c) => c.key)).toEqual(['index', 'description', 'quantity', 'total']);

    const heading = screen.getByRole('textbox', { name: 'Heading for index' });
    await userEvent.clear(heading);
    await userEvent.type(heading, 'S.No');
    expect(last[0]).toEqual({ key: 'index', label: 'S.No' });

    await userEvent.click(screen.getByRole('button', { name: 'Move Amount up' }));
    expect(last.map((c) => c.key)).toEqual(['index', 'description', 'total', 'quantity']);

    await userEvent.click(screen.getByRole('checkbox', { name: 'Show Qty' }));
    expect(last.map((c) => c.key)).toEqual(['index', 'description', 'total']);
    expect(screen.getByRole('checkbox', { name: 'Show Description' })).toBeDisabled();
  });
});
