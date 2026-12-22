import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, MailCheck, XCircle } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, ErrorAlert, Field, Input, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AuthLayout, SocialButtons } from './AuthLayout';
import { PasswordHints, passwordChecks } from './SignupPage';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const send = useMutation({ mutationFn: () => api('/auth/forgot-password', { method: 'POST', body: { email } }) });
  if (send.isSuccess) {
    return (
      <AuthLayout title="Check your inbox" subtitle={<>If {email} has an account, we have sent a link to reset its password. The link works for one hour.</>}>
        <div className="mb-6 grid size-14 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><MailCheck className="size-7" aria-hidden /></div>
        <Link to="/login" className="text-sm font-medium text-brand-600 hover:underline">Back to sign in</Link>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Reset your password" subtitle="Enter the email you sign in with and we will send you a reset link.">
      <form onSubmit={(e) => { e.preventDefault(); send.mutate(); }} className="space-y-4" noValidate>
        <Field label="Email">{(p) => <Input {...p} type="email" autoFocus autoComplete="email" className="h-10" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <ErrorAlert error={send.error} />
        <Button type="submit" size="lg" className="w-full" loading={send.isPending} disabled={!email}>Send reset link</Button>
      </form>
      <p className="mt-6 text-center text-sm text-slate-500"><Link to="/login" className="font-medium text-brand-600 hover:underline">Back to sign in</Link></p>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const invite = params.get('invite') === '1';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const reset = useMutation({
    mutationFn: () => api('/auth/reset-password', { method: 'POST', body: { token, password } }),
    onSuccess: () => navigate(`/login?notice=${invite ? 'invite-accepted' : 'password-reset'}`, { replace: true }),
  });
  const ok = passwordChecks(password).every((c) => c.ok) && password === confirm;
  const submit = (e: FormEvent) => { e.preventDefault(); reset.mutate(); };
  if (!token) return <Navigate to="/forgot-password" replace />;
  return (
    <AuthLayout title={invite ? 'Accept your invitation' : 'Choose a new password'} subtitle={invite ? 'Choose a password to start using your workspace.' : 'You will be signed out everywhere else.'}>
      {/* An invitation is accepted by a provider sign-in with the invited email too (not where the organisation requires 2FA). */}
      {invite && <SocialButtons intent="login" next="/" divider="or choose a password" intro="Use the account of the email address this invitation was sent to." />}
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <Field label="New password">{(p) => <Input {...p} type="password" autoFocus autoComplete="new-password" className="h-10" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          {password && <PasswordHints value={password} />}
        </div>
        <Field label="Confirm password" error={confirm && confirm !== password ? 'The passwords do not match' : undefined}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" className="h-10" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        </Field>
        <ErrorAlert error={reset.error} />
        <Button type="submit" size="lg" className="w-full" loading={reset.isPending} disabled={!ok}>{invite ? 'Join workspace' : 'Change password'}</Button>
      </form>
    </AuthLayout>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const { status, reload } = useAuth();
  const token = params.get('token') ?? '';
  const started = useRef(false);
  const verify = useMutation({ mutationFn: () => api<{ verified: boolean }>('/auth/verify-email', { method: 'POST', body: { token } }) });
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    verify.mutate(undefined, { onSuccess: () => { if (status === 'authenticated') void reload(); } });
  }, [token, verify, status, reload]);

  const home = status === 'authenticated' ? '/' : '/login';
  return (
    <AuthLayout title={verify.isSuccess ? 'Email verified' : verify.isError || !token ? 'Link not valid' : 'Verifying your email'}>
      {verify.isSuccess ? (
        <div className="space-y-5">
          <div className="grid size-14 place-items-center rounded-2xl bg-emerald-50 text-emerald-600"><CheckCircle2 className="size-7" aria-hidden /></div>
          <p className="text-sm text-slate-600">Thanks. Your email address is confirmed.</p>
          <Link to={home} className="inline-flex h-10 items-center rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">Continue</Link>
        </div>
      ) : verify.isError || !token ? (
        <div className="space-y-5">
          <div className="grid size-14 place-items-center rounded-2xl bg-red-50 text-red-600"><XCircle className="size-7" aria-hidden /></div>
          <ErrorAlert error={verify.error ?? 'This link is incomplete.'} />
          <p className="text-sm text-slate-600">Sign in and use “Resend email” on the banner to get a new link.</p>
          <Link to={home} className="text-sm font-medium text-brand-600 hover:underline">Continue</Link>
        </div>
      ) : <Spinner />}
    </AuthLayout>
  );
}

/** Where the API sends the browser after a social sign-in: the refresh cookie is set, so the session restores itself. */
export function OAuthCallbackPage() {
  const { status } = useAuth();
  const [params] = useSearchParams();
  const next = params.get('next');
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
  if (status === 'authenticated') return <Navigate to={safeNext} replace />;
  if (status === 'anonymous') return <Navigate to={`/login?error=${encodeURIComponent('The sign-in did not complete. Try again')}`} replace />;
  return <div className="grid h-full place-items-center"><Spinner label="Signing you in" /></div>;
}
