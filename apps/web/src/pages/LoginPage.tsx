import { useQuery } from '@tanstack/react-query';
import { Building2, ChevronRight } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { Button, ErrorAlert, Field, Input, Notice, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AuthLayout, SocialButtons, useProviders } from '@/pages/auth/AuthLayout';

interface Workspace { slug: string; name: string }

function WorkspaceList({ workspaces, onPick, busy }: { workspaces: Workspace[]; onPick: (slug: string) => void; busy?: string | null }) {
  return (
    <ul className="space-y-2">
      {workspaces.map((w) => (
        <li key={w.slug}>
          <button type="button" disabled={!!busy} onClick={() => onPick(w.slug)}
            className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left transition-colors hover:border-brand-300 hover:bg-brand-50/40 disabled:opacity-60">
            <span className="grid size-9 place-items-center rounded-lg bg-brand-50 text-brand-600"><Building2 className="size-4" aria-hidden /></span>
            <span className="flex-1">
              <span className="block text-sm font-medium text-slate-900">{w.name}</span>
              <span className="block text-xs text-slate-500">{w.slug}</span>
            </span>
            {busy === w.slug ? <Spinner label="" /> : <ChevronRight className="size-4 text-slate-400" aria-hidden />}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** "Continue with Google" found the email in several workspaces: pick one. */
function ChooseFromTicket({ ticket }: { ticket: string }) {
  const { acceptToken } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: ['auth', 'workspaces', ticket],
    queryFn: ({ signal }) => api<{ email: string; workspaces: Workspace[] }>('/auth/oauth/workspaces', { query: { ticket }, signal }),
    retry: false,
  });
  const pick = async (slug: string) => {
    setBusy(slug);
    setError(null);
    try {
      const r = await api<{ accessToken: string }>('/auth/oauth/choose', { method: 'POST', body: { ticket, tenant: slug } });
      await acceptToken(r.accessToken);
    } catch (e) {
      setError(e);
      setBusy(null);
    }
  };
  return (
    <AuthLayout title="Choose a workspace" subtitle={q.data ? <>{q.data.email} belongs to more than one organisation.</> : undefined}>
      {q.isPending ? <Spinner /> : q.error ? (
        <div className="space-y-4">
          <ErrorAlert error={q.error} />
          <Link to="/login" className="text-sm font-medium text-brand-600 hover:underline">Back to sign in</Link>
        </div>
      ) : (
        <div className="space-y-4">
          <WorkspaceList workspaces={q.data.workspaces} onPick={(s) => void pick(s)} busy={busy} />
          <ErrorAlert error={error} />
        </div>
      )}
    </AuthLayout>
  );
}

export function LoginPage() {
  const { status, login } = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  const providers = useProviders();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [tenant, setTenant] = useState<string | undefined>();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const from = (location.state as { from?: string } | null)?.from ?? '/';

  if (status === 'authenticated') return <Navigate to={from} replace />;
  const chooseTicket = params.get('choose');
  if (chooseTicket) return <ChooseFromTicket ticket={chooseTicket} />;
  const oauthError = params.get('error');
  const notice = params.get('notice');

  const attempt = async (input: { tenant?: string; totp?: string }) => {
    setBusy(true);
    setError(null);
    try {
      await login({ email, password, ...(input.tenant ? { tenant: input.tenant } : {}), ...(input.totp ? { totp: input.totp } : {}) });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TOTP_REQUIRED') {
        setNeedTotp(true);
      } else if (err instanceof ApiError && err.code === 'CHOOSE_WORKSPACE') {
        setWorkspaces((err.details as { workspaces: Workspace[] }).workspaces);
      } else {
        setError(err);
        if (needTotp) setTotp('');
      }
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void attempt({ tenant, ...(needTotp ? { totp } : {}) });
  };

  const startOver = () => { setNeedTotp(false); setTotp(''); setWorkspaces(null); setTenant(undefined); setError(null); };

  if (workspaces && !needTotp) {
    return (
      <AuthLayout title="Choose a workspace" subtitle={<>{email} belongs to more than one organisation.</>}>
        <div className="space-y-4">
          <WorkspaceList workspaces={workspaces} busy={busy ? tenant : null} onPick={(slug) => { setTenant(slug); void attempt({ tenant: slug }); }} />
          <ErrorAlert error={error} />
          <Button variant="link" onClick={startOver}>Use a different account</Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={needTotp ? 'Two-step verification' : 'Welcome back'}
      subtitle={needTotp ? 'Enter the 6-digit code from your authenticator app.' : 'Sign in to your workspace.'}
    >
      {oauthError && <Notice tone="red" className="mb-5">{oauthError}</Notice>}
      {notice === 'password-reset' && <Notice tone="green" className="mb-5">Your password has been changed. Sign in with the new one.</Notice>}
      {notice === 'invite-accepted' && <Notice tone="green" className="mb-5">You're in. Sign in with your email and the password you just chose.</Notice>}
      {!needTotp && <SocialButtons intent="login" next={from !== '/' ? from : undefined} />}
      <form onSubmit={submit} className="space-y-4" noValidate>
        {!needTotp ? (
          <>
            <Field label="Email">
              {(p) => <Input {...p} type="email" autoComplete="username" required autoFocus placeholder="you@company.com" className="h-10" value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="login-password" className="text-[13px] font-medium text-slate-700">Password</label>
                <Link to="/forgot-password" className="text-xs font-medium text-brand-600 hover:underline">Forgot password?</Link>
              </div>
              <Input id="login-password" type="password" autoComplete="current-password" required className="h-10" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
          </>
        ) : (
          <Field label="Authentication code">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                autoFocus
                className="h-11 text-center text-lg tracking-[0.5em]"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
              />
            )}
          </Field>
        )}
        <ErrorAlert error={error} />
        <Button type="submit" size="lg" className="w-full" loading={busy} disabled={needTotp ? totp.length !== 6 : !email || !password}>
          {needTotp ? 'Verify' : 'Sign in'}
        </Button>
        {needTotp && (
          <Button variant="link" className="w-full" onClick={startOver}>Use a different account</Button>
        )}
      </form>
      {!needTotp && providers.data?.signupEnabled !== false && (
        <p className="mt-6 text-center text-sm text-slate-500">
          New here? <Link to="/signup" className="font-medium text-brand-600 hover:underline">Start your free trial</Link>
        </p>
      )}
    </AuthLayout>
  );
}
