import { useQuery } from '@tanstack/react-query';
import { BarChart3, CheckCircle2, Layers, Repeat, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '@/lib/api';
import { APP_NAME } from '@/lib/brand';
import { cn } from '@/lib/utils';

export interface ProvidersInfo {
  providers: { id: 'google' | 'microsoft' | 'zoho'; label: string }[];
  signupEnabled: boolean;
  trialDays: number;
}

export function useProviders() {
  return useQuery({
    queryKey: ['auth', 'providers'],
    queryFn: ({ signal }) => api<ProvidersInfo>('/auth/providers', { signal }),
    staleTime: 10 * 60_000,
    retry: false,
  });
}

export function Logo({ className, light }: { className?: string; light?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <span className="relative grid size-9 place-items-center overflow-hidden rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 shadow-lg shadow-brand-700/30">
        <svg viewBox="0 0 24 24" className="size-5 text-white" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 17 9.5 11.5l3.5 3.5L20 8" /><path d="M15 8h5v5" />
        </svg>
      </span>
      <span className={cn('text-lg font-semibold tracking-tight', light ? 'text-white' : 'text-slate-900')}>{APP_NAME}</span>
    </span>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function MicrosoftIcon() {
  return (
    <svg viewBox="0 0 21 21" className="size-4.5" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" /><rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" /><rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

function ZohoIcon() {
  return (
    <svg viewBox="0 0 40 16" className="h-4 w-9" aria-hidden>
      <rect x="0" y="2" width="9" height="12" rx="1.5" fill="#e42527" /><rect x="10" y="2" width="9" height="12" rx="1.5" fill="#089949" />
      <rect x="20" y="2" width="9" height="12" rx="1.5" fill="#226db4" /><rect x="30" y="2" width="9" height="12" rx="1.5" fill="#f9b21d" />
    </svg>
  );
}

const PROVIDER_ICON = { google: GoogleIcon, microsoft: MicrosoftIcon, zoho: ZohoIcon };
const PROVIDER_NAME = { google: 'Google', microsoft: 'Microsoft', zoho: 'Zoho' };

/** "Continue with Google / Microsoft / Zoho": full-page redirects to the API, which comes back to /auth/callback. */
export function SocialButtons({ intent, next, divider = 'or use your email', intro }: { intent: 'login' | 'signup'; next?: string; divider?: string; intro?: ReactNode }) {
  const providers = useProviders();
  const list = providers.data?.providers ?? [];
  if (!list.length) return null;
  const href = (id: string) => `/api/v1/auth/oauth/${id}/start?intent=${intent}${next ? `&next=${encodeURIComponent(next)}` : ''}`;
  return (
    <>
      {intro && <p className="mb-3 text-sm text-slate-600">{intro}</p>}
      <div className="grid gap-2">
        {list.map((p) => {
          const Icon = PROVIDER_ICON[p.id] ?? GoogleIcon;
          return (
            <a key={p.id} href={href(p.id)}
              className="flex h-10 items-center justify-center gap-3 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 shadow-xs transition-colors hover:border-slate-300 hover:bg-slate-50">
              <Icon />
              {intent === 'signup' ? 'Sign up' : 'Continue'} with {PROVIDER_NAME[p.id] ?? p.label}
            </a>
          );
        })}
      </div>
      <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
        <span className="h-px flex-1 bg-slate-200" />{divider}<span className="h-px flex-1 bg-slate-200" />
      </div>
    </>
  );
}

const HIGHLIGHTS = [
  { icon: BarChart3, title: 'Pipeline to payment', text: 'Leads, deals, quotes, orders and GST invoices in one flow.' },
  { icon: Repeat, title: 'Licences that bill themselves', text: 'Co-terminous add-ons, pro-rata to the day, renewals on time.' },
  { icon: Layers, title: 'Stock with serial numbers', text: 'Purchase orders, goods receipts, deliveries and a full ledger.' },
  { icon: ShieldCheck, title: 'Built for teams', text: 'Roles, profiles, field-level access and an audit trail.' },
];

/** Split screen: the form on the left, the product story on the right. */
export function AuthLayout({ children, title, subtitle, wide }: { children: ReactNode; title: ReactNode; subtitle?: ReactNode; wide?: boolean }) {
  return (
    <div className="grid grid-cols-1 min-h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col bg-white px-6 py-8 sm:px-12">
        <Link to="/login" aria-label="Home"><Logo /></Link>
        <div className="flex flex-1 items-center justify-center py-10">
          <div className={cn('w-full animate-slide-up', wide ? 'max-w-lg' : 'max-w-sm')}>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
            {subtitle && <p className="mt-1.5 text-sm text-slate-500">{subtitle}</p>}
            <div className="mt-7">{children}</div>
          </div>
        </div>
        <p className="text-xs text-slate-400">© {new Date().getFullYear()} {APP_NAME}. All rights reserved.</p>
      </div>

      <aside className="relative hidden overflow-hidden bg-ink-950 lg:block">
        <div className="bg-grid absolute inset-0" aria-hidden />
        <div className="absolute -top-40 -right-40 size-[34rem] rounded-full bg-brand-600/40 blur-3xl" aria-hidden />
        <div className="absolute -bottom-48 -left-24 size-[30rem] rounded-full bg-sky-500/20 blur-3xl" aria-hidden />
        <div className="relative flex h-full flex-col justify-center px-14 py-12 xl:px-20">
          <p className="inline-flex w-fit items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-brand-100 ring-1 ring-white/15">
            <span className="size-1.5 rounded-full bg-emerald-400" /> CRM, billing and inventory in one place
          </p>
          <h2 className="mt-5 max-w-md text-3xl leading-tight font-semibold tracking-tight text-white xl:text-4xl">
            Sell, bill and renew without the spreadsheets.
          </h2>
          <ul className="mt-10 grid max-w-lg gap-5">
            {HIGHLIGHTS.map((h) => (
              <li key={h.title} className="flex gap-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/10 text-brand-200 ring-1 ring-white/10"><h.icon className="size-5" aria-hidden /></span>
                <div>
                  <p className="font-medium text-white">{h.title}</p>
                  <p className="text-sm text-slate-400">{h.text}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-12 max-w-lg rounded-2xl bg-white/5 p-5 ring-1 ring-white/10 backdrop-blur">
            <div className="flex items-center gap-2 text-sm text-slate-300">
              <CheckCircle2 className="size-4 text-emerald-400" aria-hidden /> GST-ready: CGST, SGST and IGST worked out on every line
            </div>
            <div className="mt-2 flex items-center gap-2 text-sm text-slate-300">
              <CheckCircle2 className="size-4 text-emerald-400" aria-hidden /> Sign in with Google, Microsoft or Zoho
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
