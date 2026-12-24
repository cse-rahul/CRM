import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ButtonRow } from './ButtonsPage';

const PROFILES = [{ id: 'p-exec', name: 'Sales Executive' }, { id: 'p-mgr', name: 'Sales Manager' }];

describe('ButtonRow', () => {
  it('hides a button from everyone, then from the ticked profiles only, then shows it again', async () => {
    const onSave = vi.fn();
    render(<ul><ButtonRow rule={{ button: 'new', label: 'New / Create', everyone: false, profileIds: [] }} profiles={PROFILES} saving={false} onSave={onSave} /></ul>);
    const mode = screen.getByRole('combobox', { name: 'New / Create shows to' });

    await userEvent.selectOptions(mode, 'none');
    expect(onSave).toHaveBeenLastCalledWith({ everyone: true, profileIds: [] });
    expect(screen.getByText('Off for everyone')).toBeInTheDocument();

    await userEvent.selectOptions(mode, 'profiles');
    expect(onSave).toHaveBeenCalledTimes(1); // nothing to save until a profile is ticked
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sales Executive' }));
    expect(onSave).toHaveBeenLastCalledWith({ everyone: false, profileIds: ['p-exec'] });
    expect(screen.getByText('Off for 1 profile')).toBeInTheDocument();

    await userEvent.selectOptions(mode, 'all');
    expect(onSave).toHaveBeenLastCalledWith({ everyone: false, profileIds: [] });
  });
});
