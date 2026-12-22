import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportPath } from '@/components/records/Transfer';
import { ToastProvider } from '@/components/Toast';
import { decodeCsv, ImportPage, missingRequired, templateCsv, type ImportColumn, type ImportJob } from './ImportPage';

const col = (key: string, label: string, extra: Partial<ImportColumn> = {}): ImportColumn => ({
  key, label, type: 'text', required: false, importable: true, matchable: false, ...extra,
});
const COLUMNS = [
  col('recordNo', 'Record ID', { importable: false, matchable: true }),
  col('company', 'Company'),
  col('lastName', 'Last name', { required: true }),
  col('customFields.notes', 'Notes, "internal"'),
];

describe('import helpers', () => {
  it('reads UTF-8, and falls back to Windows-1252 for files Excel saved the old way', () => {
    expect(decodeCsv(new TextEncoder().encode('Name\nजय ₹').buffer as ArrayBuffer)).toBe('Name\nजय ₹');
    expect(decodeCsv(new Uint8Array([0x4e, 0x61, 0x6d, 0xe9]).buffer)).toBe('Namé');
  });

  it('makes a template of the importable fields, mandatory ones first', () => {
    expect(templateCsv(COLUMNS)).toBe('\ufeffLast name,Company,"Notes, ""internal"""\r\n');
  });

  it('lists mandatory fields with no column, except when only updating', () => {
    expect(missingRequired(COLUMNS, { 0: 'company' }, 'CREATE').map((c) => c.key)).toEqual(['lastName']);
    expect(missingRequired(COLUMNS, { 0: 'company', 1: 'lastName' }, 'UPSERT')).toEqual([]);
    expect(missingRequired(COLUMNS, { 0: 'company' }, 'UPDATE')).toEqual([]);
  });

  it('exports with the list filters, sort and columns', () => {
    expect(exportPath({ module: 'LEAD' }, { conditions: [] })).toBe('/exports/LEAD');
    const path = exportPath({ module: 'LEAD' }, { conditions: [{ field: 'leadStatus', op: 'eq', value: 'New' }], sort: '-createdAt', columns: ['name', 'email'] });
    const q = new URLSearchParams(path.split('?')[1]);
    expect(JSON.parse(q.get('filter')!)).toEqual([{ field: 'leadStatus', op: 'eq', value: 'New' }]);
    expect(q.get('sort')).toBe('-createdAt');
    expect(q.get('columns')).toBe('name,email');
    expect(q.get('format')).toBeNull();
    expect(exportPath({ module: 'LEAD' }, { conditions: [], format: 'xlsx' })).toBe('/exports/LEAD?format=xlsx');
  });
});

// ───────────── Result screen ─────────────

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const META = {
  module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads', titleFields: ['name'], sections: [], defaultSort: '-createdAt',
  fields: [], customFields: [], related: [], features: {}, can: { view: true, create: true, edit: true, delete: true, import: true, export: true },
};
const JOB: ImportJob = {
  id: 'job-1', module: 'LEAD', fileName: 'leads.csv', status: 'DONE', mode: 'CREATE', matchField: 'email', headers: ['Last name', 'Email'],
  mapping: { 0: 'lastName', 1: 'email' }, options: { blank: 'ignore', dateOrder: 'DMY' },
  totalRows: 4, processedRows: 4, createdCount: 1, updatedCount: 0, skippedCount: 1, failedCount: 2,
  error: null, createdAt: '2027-01-01T00:00:00Z', startedAt: null, finishedAt: '2027-01-01T00:01:00Z', undoneAt: null, rowsKeptUntil: '2027-01-31T00:01:00Z',
};
const ROWS: Record<string, unknown> = {
  FAILED: { headers: JOB.headers, nextAfter: null, items: [
    { rowNumber: 3, status: 'FAILED', message: 'Email: Invalid email', recordId: null, recordNo: null, cells: ['Iyer', 'not-an-email'] },
    { rowNumber: 5, status: 'FAILED', message: 'Last name is required', recordId: null, recordNo: null, cells: ['', 'x@y.in'] },
  ] },
  SKIPPED: { headers: JOB.headers, nextAfter: null, items: [
    { rowNumber: 4, status: 'SKIPPED', message: 'Already exists as LD-000012 (same Email)', recordId: 'lead-12', recordNo: 'LD-000012', cells: ['Shah', 'shah@x.in'] },
  ] },
};

afterEach(() => vi.unstubAllGlobals());

describe('import result', () => {
  it('shows the failed rows with their reason, and the skipped ones with the record they matched, on a click', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'http://x');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      if (path === '/meta/modules') return json([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path === '/meta/modules/LEAD') return json(META);
      if (path === '/imports/fields/LEAD') return json({ module: 'LEAD', importable: true, limits: { maxBytes: 1, maxRows: 1 }, columns: [] });
      if (path === '/imports/job-1') return json(JOB);
      if (path === '/imports/job-1/rows') { asked.push(url.searchParams.get('status')!); return json(ROWS[url.searchParams.get('status')!]); }
      return json({});
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/leads/import?job=job-1']}>
          <ToastProvider><Routes><Route path="/:modulePath/import" element={<ImportPage />} /></Routes></ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Email: Invalid email')).toBeInTheDocument();
    expect(screen.getByText('Failed rows (2)')).toBeInTheDocument();
    expect(screen.getByText('not-an-email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Failed\s*2/ })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: /Skipped\s*1/ }));
    expect(await screen.findByText('Already exists as LD-000012 (same Email)')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'LD-000012' });
    expect(link).toHaveAttribute('href', '/leads/lead-12');
    expect(within(link.closest('table')!).getByText('shah@x.in')).toBeInTheDocument();
    expect(asked).toEqual(['FAILED', 'SKIPPED']);
    expect(screen.getByRole('button', { name: /Download sheet/ })).toBeInTheDocument();
    expect(screen.getByText(/rows and Undo are kept until/)).toBeInTheDocument();
  });

  it('after the rows are removed, keeps the counts but offers no rows, sheets or Undo', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input), 'http://x');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      if (path === '/meta/modules') return json([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path === '/meta/modules/LEAD') return json(META);
      if (path === '/imports/fields/LEAD') return json({ module: 'LEAD', importable: true, limits: { maxBytes: 1, maxRows: 1 }, columns: [] });
      if (path === '/imports/job-1') return json({ ...JOB, rowsPurgedAt: '2027-02-01T00:00:00Z', rowsKeptUntil: null });
      if (path === '/imports/job-1/rows') asked.push(path);
      return json({});
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/leads/import?job=job-1']}>
          <ToastProvider><Routes><Route path="/:modulePath/import" element={<ImportPage />} /></Routes></ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Row details removed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Failed\s*2/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Undo import/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Rows not imported/ })).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('import upload', () => {
  it('sends an Excel workbook as it is, with the .xlsx content type, for the server to read', async () => {
    const sent: { type: string | null; size: number; fileName: string | null }[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input), 'http://x');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      if (path === '/meta/modules') return json([{ module: 'LEAD', path: 'leads', label: 'Lead', plural: 'Leads' }]);
      if (path === '/meta/modules/LEAD') return json(META);
      if (path === '/imports/fields/LEAD') return json({ module: 'LEAD', importable: true, limits: { maxBytes: 1_000_000, maxRows: 50_000 }, columns: COLUMNS });
      if (path === '/imports' && init?.method === 'POST') {
        const body = init.body as ArrayBuffer;
        sent.push({ type: new Headers(init.headers).get('Content-Type'), size: body.byteLength, fileName: url.searchParams.get('fileName') });
        return new Response(JSON.stringify({ code: 'INVALID_FILE', message: 'The sheet has no rows' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      if (path === '/imports') return json([]);
      return json({});
    }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/leads/import']}>
          <ToastProvider><Routes><Route path="/:modulePath/import" element={<ImportPage />} /></Routes></ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Drop a CSV or Excel file here')).toBeInTheDocument();
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const file = new File([bytes], 'leads.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer }); // jsdom has no Blob.arrayBuffer
    await userEvent.upload(screen.getByLabelText('CSV or Excel file'), file);
    expect(await screen.findByText('The sheet has no rows')).toBeInTheDocument();
    expect(sent).toEqual([{ type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 8, fileName: 'leads.xlsx' }]);
  });
});
