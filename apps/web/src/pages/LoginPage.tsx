import { useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Button, Card, ErrorAlert, Field, Input } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function LoginPage() {
  const { status, login } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'authenticated') {
    const from = (location.state as { from?: string } | null)?.from ?? '/accounts';
    return <Navigate to={from} replace />;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({ email, password, ...(needTotp ? { totp } : {}) });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TOTP_REQUIRED') {
        setNeedTotp(true);
      } else {
        setError(err);
        if (needTotp) setTotp('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-full place-items-center bg-slate-100 px-4">
      <Card className="w-full max-w-sm p-8">
        <div className="mb-6 flex items-center gap-2">
          <div className="grid size-8 place-items-center rounded-md bg-brand-600 font-bold text-white">C</div>
          <h1 className="text-lg font-semibold text-slate-900">Sign in to CRM</h1>
        </div>
        <form onSubmit={submit} className="space-y-4" noValidate>
          {!needTotp ? (
            <>
              <Field label="Email">
                {(p) => <Input {...p} type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />}
              </Field>
              <Field label="Password">
                {(p) => <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
              </Field>
            </>
          ) : (
            <Field label="Authentication code" hint="Enter the 6-digit code from your authenticator app.">
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\d{6}"
                  maxLength={6}
                  autoFocus
                  value={totp}
                  onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
                />
              )}
            </Field>
          )}
          <ErrorAlert error={error} />
          <Button type="submit" className="w-full" loading={busy} disabled={needTotp ? totp.length !== 6 : !email || !password}>
            {needTotp ? 'Verify' : 'Sign in'}
          </Button>
          {needTotp && (
            <Button variant="link" className="w-full" onClick={() => { setNeedTotp(false); setTotp(''); setError(null); }}>
              Use a different account
            </Button>
          )}
        </form>
      </Card>
    </div>
  );
}
