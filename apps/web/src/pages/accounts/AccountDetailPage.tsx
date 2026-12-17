import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pencil, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { formatCustomValue } from '@/components/CustomFieldInput';
import { Badge, Button, Card, CardHeader, Dialog, ErrorAlert, Spinner } from '@/components/ui';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, inr, stateName, timeAgo } from '@/lib/format';
import { useCustomFields } from '@/lib/queries';
import type { Account, Address, Page, TimelineItem } from '@/lib/types';

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm break-words text-slate-900">{children ?? '—'}</dd>
    </div>
  );
}

function formatAddress(a: Address | null | undefined): ReactNode {
  if (!a) return '—';
  return (
    <span className="whitespace-pre-line">
      {[a.line1, a.line2, `${a.city} ${a.pincode}`, stateName(a.stateCode)].filter(Boolean).join('\n')}
    </span>
  );
}

const ACTION_TONE: Record<string, 'green' | 'brand' | 'red' | 'amber' | 'slate'> = {
  CREATE: 'green', UPDATE: 'brand', DELETE: 'red', RESTORE: 'amber',
};

function showValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '∅';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function Timeline({ accountId }: { accountId: string }) {
  const timeline = useInfiniteQuery({
    queryKey: ['accounts', accountId, 'timeline'],
    queryFn: ({ pageParam, signal }) =>
      api<Page<TimelineItem>>(`/accounts/${accountId}/timeline`, { query: { cursor: pageParam, limit: 25 }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = timeline.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Card>
      <CardHeader title="History" />
      <div className="px-5 py-4">
        {timeline.isPending ? <Spinner /> : timeline.error ? <ErrorAlert error={timeline.error} /> : !items.length ? (
          <p className="text-sm text-slate-500">No history yet.</p>
        ) : (
          <ol className="space-y-4">
            {items.map((it) => (
              <li key={it.id} className="text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={ACTION_TONE[it.action] ?? 'slate'}>{it.action}</Badge>
                  <span className="text-slate-700">{it.actor?.name ?? (it.actorType === 'SYSTEM' ? 'System' : it.actorType)}</span>
                  <time dateTime={it.at} title={formatDateTime(it.at)} className="text-xs text-slate-500">{timeAgo(it.at)}</time>
                </div>
                {it.action === 'UPDATE' && it.changes && (
                  <ul className="mt-1.5 space-y-0.5 border-l-2 border-slate-200 pl-3 text-xs">
                    {Object.entries(it.changes).map(([field, c]) => (
                      <li key={field}>
                        <span className="font-medium text-slate-700">{field}</span>{' '}
                        <span className="text-slate-500 line-through">{showValue(c.old)}</span>{' → '}
                        <span className="text-slate-900">{showValue(c.new)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
        {timeline.hasNextPage && (
          <Button variant="link" size="sm" className="mt-3" loading={timeline.isFetchingNextPage} onClick={() => void timeline.fetchNextPage()}>
            Show older
          </Button>
        )}
      </div>
    </Card>
  );
}

export function AccountDetailPage() {
  const { id = '' } = useParams();
  const { can, fieldAccess } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const account = useQuery({
    queryKey: ['accounts', id],
    queryFn: ({ signal }) => api<Account>(`/accounts/${id}`, { signal }),
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
  });
  const fields = useCustomFields('ACCOUNT');

  const remove = useMutation({
    mutationFn: () => api(`/accounts/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      navigate('/accounts', { replace: true });
    },
  });

  if (account.error instanceof ApiError && (account.error.status === 404 || account.error.status === 400)) return <NotFoundPage />;
  if (account.isPending) return <Spinner className="m-8" />;
  if (account.error) return <ErrorAlert error={account.error} />;

  const a = account.data;
  const visible = (f: string) => fieldAccess('ACCOUNT', f) !== 'HIDDEN';

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/accounts" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" aria-hidden /> Accounts
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{a.name}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {[a.industry, a.owner && `Owner: ${a.owner.name}`, `Updated ${timeAgo(a.updatedAt)}`].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="flex gap-2">
          {can('ACCOUNT', 'edit') && (
            <Button variant="outline" onClick={() => navigate(`/accounts/${id}/edit`)}><Pencil className="size-4" aria-hidden /> Edit</Button>
          )}
          {can('ACCOUNT', 'delete') && (
            <Button variant="outline" className="text-red-700" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-4" aria-hidden /> Delete
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Details" />
            <dl className="grid gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-2">
              {visible('gstin') && <Item label="GSTIN"><span className="font-mono">{a.gstin ?? '—'}</span></Item>}
              {visible('pan') && <Item label="PAN"><span className="font-mono">{a.pan ?? '—'}</span></Item>}
              {visible('billingStateCode') && <Item label="State (place of supply)">{stateName(a.billingStateCode)}</Item>}
              {visible('phone') && <Item label="Phone">{a.phone ?? '—'}</Item>}
              {visible('website') && (
                <Item label="Website">
                  {a.website ? <a href={a.website} target="_blank" rel="noreferrer noopener" className="text-brand-700 hover:underline">{a.website}</a> : '—'}
                </Item>
              )}
              {visible('creditLimit') && <Item label="Credit limit">{inr(a.creditLimit)}</Item>}
              {visible('billingAddress') && <Item label="Billing address">{formatAddress(a.billingAddress)}</Item>}
              {visible('shippingAddress') && <Item label="Shipping address">{formatAddress(a.shippingAddress)}</Item>}
            </dl>
          </Card>

          {!!fields.data?.length && (
            <Card>
              <CardHeader title="Additional fields" />
              <dl className="grid gap-x-6 gap-y-4 px-5 py-4 sm:grid-cols-2">
                {fields.data.map((f) => (
                  <Item key={f.apiName} label={f.label}>{formatCustomValue(f, a.customFields?.[f.apiName])}</Item>
                ))}
              </dl>
            </Card>
          )}
        </div>
        <Timeline accountId={id} />
      </div>

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete account?">
        <div className="space-y-4 px-5 py-4">
          <p className="text-sm text-slate-600">
            <strong>{a.name}</strong> will be moved out of lists and search. An administrator can restore it later.
          </p>
          <ErrorAlert error={remove.error} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
