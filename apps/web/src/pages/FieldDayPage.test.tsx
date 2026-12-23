import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { FieldDayPage, type FieldDay, type Visit } from './FieldDayPage';

vi.mock('@/lib/geo', () => ({ currentFix: async () => ({ lat: 28.6, lng: 77.2, accuracy: 12 }), osmLink: () => '#' }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const DAY: FieldDay = {
  id: 'd1', day: '2026-12-23', startFrom: 'Office', vehicle: 'Two-wheeler', startAt: '2026-12-23T04:00:00Z', startLat: 28.6, startLng: 77.2, endAt: null,
  legs: [], routeKm: null, routeSource: null, manualKm: null, manualReason: null, notes: null, claimId: null, km: null,
};
const VISIT: Visit = {
  id: 'm1', title: 'Visit', startsAt: '2026-12-23T06:00:00Z', status: 'Planned', visitPurpose: 'Demo / POC', outcome: null, nextAction: null, followUpDate: null,
  checkInAt: null, checkInLat: null, checkInLng: null, checkInAccuracy: null, checkInDistance: null, onSite: null, checkOutAt: null,
  account: { id: 'a1', name: 'Acme Infra', hasLocation: false }, contact: null,
};

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ToastProvider><FieldDayPage /></ToastProvider></MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('FieldDayPage', () => {
  it('asks for consent before anything else', async () => {
    const posts: string[] = [];
    let consent = false;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') { posts.push(url); consent = true; return json(200, { consent: true }); }
      return json(200, { today: '2026-12-23', consent, geofenceMeters: 300, day: null, visits: [] });
    }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'I agree' }));
    expect(await screen.findByRole('button', { name: /Start day/ })).toBeInTheDocument();
    expect(posts.some((u) => u.endsWith('/field/consent'))).toBe(true);
  });

  it('checks in with the location and can save it as the customer location', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/meetings/m1/check-in')) {
        bodies.push(JSON.parse(String(init.body)));
        return json(200, { ...VISIT, checkInAt: '2026-12-23T06:05:00Z', onSite: true, checkInDistance: 0 });
      }
      return json(200, { today: '2026-12-23', consent: true, geofenceMeters: 300, day: DAY, visits: [VISIT] });
    }));
    mount();
    expect(await screen.findByText('Acme Infra')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Save as customer location'));
    fireEvent.click(screen.getByRole('button', { name: /Check in/ }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ lat: 28.6, lng: 77.2, accuracy: 12, saveCustomerLocation: true });
  });
});
