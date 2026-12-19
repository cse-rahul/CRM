import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, CalendarDays, KeyRound, Mail, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, buttonVariants, Card, CardHeader, DescriptionItem, ErrorAlert, Notice, PageHeader, PageSkeleton, ProgressBar } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';

export interface OrgSubscription {
  organisation: { id: string; name: string; slug: string; createdAt: string };
  plan: string; planLabel: string; isTrial: boolean; status: 'Trial' | 'Active' | 'Expired' | 'Suspended';
  startsAt: string | null; endsAt: string | null; trialEndsAt: string | null; daysLeft: number | null;
  licences: { total: number; used: number; available: number; active: number; invited: number; inactive: number };
}

export function useOrgSubscription() {
  return useQuery({ queryKey: ['admin', 'subscription'], queryFn: ({ signal }) => api<OrgSubscription>('/admin/subscription', { signal }) });
}

const STATUS_TONE = { Trial: 'amber', Active: 'green', Expired: 'red', Suspended: 'red' } as const;

/** The organisation's own subscription to Nimit360: plan, dates and licences. Bought and extended through the provider. */
export function SubscriptionPage() {
  const q = useOrgSubscription();
  if (q.isPending) return <PageSkeleton />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const s = q.data;
  const pct = s.licences.total ? (s.licences.used / s.licences.total) * 100 : 0;
  const ending = s.daysLeft !== null && s.daysLeft >= 0 && s.daysLeft <= 15;

  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader title="Subscription" icon={<BadgeCheck />} description={`${s.organisation.name}'s plan, licences and renewal date.`} />

      {s.status === 'Expired' && <Notice tone="red" title={s.isTrial ? 'Your free trial has ended' : 'Your subscription has ended'}>Contact your Nimit360 account manager to renew.</Notice>}
      {s.status === 'Suspended' && <Notice tone="red" title="This organisation is suspended">Contact your Nimit360 account manager.</Notice>}
      {ending && s.status !== 'Expired' && (
        <Notice tone="amber" title={`${s.isTrial ? 'Trial' : 'Subscription'} ends in ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'}`}>
          {s.isTrial ? 'To move to a paid plan or extend the trial, contact your Nimit360 account manager.' : 'Contact your Nimit360 account manager to renew.'}
        </Notice>
      )}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Card>
          <CardHeader title="Plan" icon={<CalendarDays />} actions={<Badge tone={STATUS_TONE[s.status]} dot>{s.status}</Badge>} />
          <div className="px-5 pb-5">
            <p className="text-2xl font-semibold tracking-tight text-slate-900">{s.planLabel}</p>
            <p className="text-sm text-slate-500">{s.isTrial ? 'Free trial' : 'Paid plan'}</p>
            <dl className="mt-4 grid grid-cols-2 gap-4">
              <DescriptionItem label="Started">{formatDate(s.startsAt)}</DescriptionItem>
              <DescriptionItem label={s.isTrial ? 'Trial ends' : 'Renews on'}>{s.endsAt ? formatDate(s.endsAt) : 'No end date'}</DescriptionItem>
              <DescriptionItem label="Days left">{s.daysLeft === null ? '—' : s.daysLeft < 0 ? `Ended ${-s.daysLeft} days ago` : s.daysLeft}</DescriptionItem>
              <DescriptionItem label="Workspace">{s.organisation.slug}</DescriptionItem>
            </dl>
          </div>
        </Card>

        <Card>
          <CardHeader title="Licences" icon={<KeyRound />}
            actions={<Link to="/settings/users" className={buttonVariants({ variant: 'ghost', size: 'xs' })}><Users className="size-3.5" /> Manage users</Link>} />
          <div className="px-5 pb-5">
            <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular">
              {s.licences.used} <span className="text-base font-normal text-slate-500">of {s.licences.total} in use</span>
            </p>
            <ProgressBar className="mt-3 h-2" value={pct} tone={pct >= 100 ? 'red' : pct >= 80 ? 'amber' : 'brand'} label="Licences in use" />
            <dl className="mt-4 grid grid-cols-3 gap-4">
              <DescriptionItem label="Active users">{s.licences.active}</DescriptionItem>
              <DescriptionItem label="Invited">{s.licences.invited}</DescriptionItem>
              <DescriptionItem label="Available">{s.licences.available}</DescriptionItem>
            </dl>
            {s.licences.inactive > 0 && <p className="mt-3 text-xs text-slate-500">{s.licences.inactive} deactivated user{s.licences.inactive === 1 ? '' : 's'} hold no licence.</p>}
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <div className="flex gap-3">
          <Mail className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />
          <div className="text-sm text-slate-600">
            <p className="font-medium text-slate-900">Need more licences, a longer trial or a different plan?</p>
            <p className="mt-1">Your Nimit360 account manager changes the plan, licence count and renewal date. Changes show here as soon as they are made.
              To free a licence now, deactivate a user who has left; their records can be handed to a colleague.</p>
          </div>
        </div>
      </Card>
    </div>
  );
}
