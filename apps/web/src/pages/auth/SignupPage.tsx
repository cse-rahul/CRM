import { Check } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, ErrorAlert, Field, Input, Notice, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AuthLayout, SocialButtons, useProviders } from './AuthLayout';

const TEAM_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'] as const;
const INDUSTRIES = ['IT services', 'Software / SaaS', 'Manufacturing', 'Distribution / Trading', 'Professional services', 'Healthcare', 'Education', 'Other'];
const PROVIDER_NAME: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', zoho: 'Zoho' };

/** The signup ticket is a signed token the API made after "Sign up with Google": its payload names the person. */
function readTicket(ticket: string | null): { email?: string; name?: string; provider?: string } | null {
  if (!ticket) return null;
  try {
    const part = ticket.split('.')[1] ?? '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    return JSON.parse(json) as { email?: string; name?: string; provider?: string };
  } catch {
    return null;
  }
}

/** The same rule the server applies: 10+ characters with three of lowercase, uppercase, digit, symbol. */
export function passwordChecks(pw: string) {
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  return [
    { ok: pw.length >= 10, label: 'At least 10 characters' },
    { ok: classes >= 3, label: 'Three of: lowercase, uppercase, digit, symbol' },
  ];
}

export function PasswordHints({ value }: { value: string }) {
  return (
    <ul className="mt-2 space-y-1">
      {passwordChecks(value).map((c) => (
        <li key={c.label} className={`flex items-center gap-1.5 text-xs ${c.ok ? 'text-emerald-700' : 'text-slate-500'}`}>
          <span className={`grid size-3.5 place-items-center rounded-full ${c.ok ? 'bg-emerald-500 text-white' : 'bg-slate-200'}`}>{c.ok && <Check className="size-2.5" />}</span>
          {c.label}
        </li>
      ))}
    </ul>
  );
}

export function SignupPage() {
  const { status, acceptToken } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const providers = useProviders();
  const ticket = params.get('ticket');
  const fromProvider = useMemo(() => readTicket(ticket), [ticket]);
  const [form, setForm] = useState({
    company: '', name: fromProvider?.name ?? '', email: '', password: '', phone: '', teamSize: '' as string, industry: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  if (status === 'authenticated' && !busy) return <Navigate to="/" replace />;
  if (providers.data && !providers.data.signupEnabled) {
    return (
      <AuthLayout title="Sign-up is closed" subtitle="Ask your administrator to invite you.">
        <Link to="/login" className="text-sm font-medium text-brand-600 hover:underline">Back to sign in</Link>
      </AuthLayout>
    );
  }
  const trialDays = providers.data?.trialDays ?? 14;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      const body = {
        company: form.company, name: form.name || undefined,
        ...(ticket ? { ticket } : { email: form.email, password: form.password }),
        phone: form.phone,
        ...(form.teamSize ? { teamSize: form.teamSize } : {}),
        ...(form.industry ? { industry: form.industry } : {}),
      };
      const r = await api<{ accessToken: string; workspace: { slug: string; name: string } }>('/auth/signup', { method: 'POST', body });
      await acceptToken(r.accessToken);
      navigate('/?welcome=1', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fieldErrors());
      setError(err);
      setBusy(false);
    }
  };

  const pwOk = passwordChecks(form.password).every((c) => c.ok);
  const phoneOk = form.phone.replace(/\D/g, '').length >= 10;
  const canSubmit = form.company.trim().length >= 2 && phoneOk && (ticket ? true : !!form.email && pwOk);

  return (
    <AuthLayout
      wide
      title="Create your workspace"
      subtitle={<>Free for {trialDays} days. No card needed. Your team can join once you are in.</>}
    >
      {fromProvider?.email ? (
        <Notice tone="brand" className="mb-5">
          Continuing with {PROVIDER_NAME[fromProvider.provider ?? ''] ?? 'your account'} as <strong>{fromProvider.email}</strong>.{' '}
          <Link to="/signup" className="font-medium underline">Use another email</Link>
        </Notice>
      ) : (
        <SocialButtons intent="signup" />
      )}
      <form onSubmit={(e) => void submit(e)} className="grid grid-cols-1 gap-4 sm:grid-cols-2" noValidate>
        <Field label="Company name" required error={errors.company} className="sm:col-span-2">
          {(p) => <Input {...p} autoFocus autoComplete="organization" className="h-10" placeholder="Acme Technologies Pvt Ltd" value={form.company} onChange={set('company')} />}
        </Field>
        <Field label="Your name" error={errors.name}>
          {(p) => <Input {...p} autoComplete="name" className="h-10" value={form.name} onChange={set('name')} />}
        </Field>
        <Field label="Mobile number" required error={errors.phone}>
          {(p) => <Input {...p} type="tel" inputMode="tel" autoComplete="tel" className="h-10" placeholder="+91 98765 43210" value={form.phone} onChange={set('phone')} />}
        </Field>
        {!ticket && (
          <>
            <Field label="Work email" required error={errors.email} className="sm:col-span-2">
              {(p) => <Input {...p} type="email" autoComplete="email" className="h-10" placeholder="you@company.com" value={form.email} onChange={set('email')} />}
            </Field>
            <div className="sm:col-span-2">
              <Field label="Password" required error={errors.password}>
                {(p) => <Input {...p} type="password" autoComplete="new-password" className="h-10" value={form.password} onChange={set('password')} />}
              </Field>
              {form.password && <PasswordHints value={form.password} />}
            </div>
          </>
        )}
        <Field label="Team size" error={errors.teamSize}>
          {(p) => (
            <Select {...p} className="h-10" value={form.teamSize} onChange={set('teamSize')}>
              <option value="">Choose…</option>
              {TEAM_SIZES.map((s) => <option key={s} value={s}>{s} people</option>)}
            </Select>
          )}
        </Field>
        <Field label="Industry" error={errors.industry}>
          {(p) => (
            <Select {...p} className="h-10" value={form.industry} onChange={set('industry')}>
              <option value="">Choose…</option>
              {INDUSTRIES.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          )}
        </Field>
        <ErrorAlert error={Object.keys(errors).length ? null : error} className="sm:col-span-2" />
        <Button type="submit" size="lg" className="sm:col-span-2" loading={busy} disabled={!canSubmit}>Create workspace</Button>
        <p className="text-xs text-slate-500 sm:col-span-2">
          By creating a workspace you agree to the terms of service and privacy policy.
        </p>
      </form>
      <p className="mt-6 text-center text-sm text-slate-500">
        Already have an account? <Link to="/login" className="font-medium text-brand-600 hover:underline">Sign in</Link>
      </p>
    </AuthLayout>
  );
}
