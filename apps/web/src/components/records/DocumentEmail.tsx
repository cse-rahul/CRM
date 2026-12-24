import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Mail, Paperclip, X } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, CardHeader, Dialog, ErrorAlert, Field, Input, Notice, Spinner, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatDateTime, timeAgo } from '@/lib/format';
import { cn } from '@/lib/utils';
import { TemplateSelect } from './PrintTemplates';

interface Draft { to: string[]; cc: string[]; subject: string; message: string; replyTo: string; attachment: { filename: string }; missingEmail: boolean }
interface SentEmail {
  id: string; toAddresses: string[]; ccAddresses: string[]; subject: string; body: string; status: 'SENT' | 'LOGGED';
  attachments: { filename: string; size: number }[]; quoteRevision: number | null; sentAt: string; sentBy: { id: string; name: string | null } | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Addresses as removable chips; typing then Enter, comma, space or leaving the box adds one. */
function RecipientInput({ id, value, onChange, placeholder, invalid }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; invalid?: boolean }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const commit = () => {
    const parts = text.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return;
    const good = parts.filter((p) => EMAIL.test(p));
    setBad(good.length !== parts.length);
    onChange([...new Set([...value, ...good])]);
    setText(parts.filter((p) => !EMAIL.test(p)).join(' '));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (['Enter', ',', ';', ' '].includes(e.key)) { e.preventDefault(); commit(); }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div className={cn('flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border bg-white px-2 py-1 shadow-xs focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20',
      invalid || bad ? 'border-red-300' : 'border-slate-300')}>
      {value.map((v) => (
        <span key={v} className="inline-flex items-center gap-1 rounded-md bg-brand-50 py-0.5 pl-2 pr-1 text-xs font-medium text-brand-800">
          {v}
          <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))} className="cursor-pointer rounded p-0.5 hover:bg-brand-100"><X className="size-3" /></button>
        </span>
      ))}
      <input id={id} value={text} onChange={(e) => { setText(e.target.value); setBad(false); }} onKeyDown={onKey} onBlur={commit} placeholder={value.length ? '' : placeholder}
        className="min-w-40 flex-1 border-0 bg-transparent py-1 text-sm outline-none placeholder:text-slate-400" />
      {bad && <span className="text-xs text-red-600">Not an email address</span>}
    </div>
  );
}

/** Compose and send a quote or an issued invoice to the customer, with its PDF attached. */
export function SendEmailDialog({ open, onClose, path, id, label }: { open: boolean; onClose: () => void; path: 'quotes' | 'invoices'; id: string; label: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const draft = useQuery({ queryKey: ['email-draft', path, id], queryFn: () => api<Draft>(`/${path}/${id}/email-draft`), enabled: open, staleTime: 0, gcTime: 0 });
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [templateId, setTemplateId] = useState('');
  useEffect(() => {
    if (!draft.data) return;
    setTo(draft.data.to); setCc(draft.data.cc); setSubject(draft.data.subject); setMessage(draft.data.message);
  }, [draft.data]);

  const send = useMutation({
    mutationFn: () => api<{ status: 'SENT' | 'LOGGED'; revision: number | null; markedSent: boolean }>(`/${path}/${id}/email`, { method: 'POST', body: { to, cc, subject, message, ...(templateId ? { templateId } : {}) } }),
    onSuccess: (r) => {
      if (r.status === 'LOGGED') toast('Saved, but not delivered: no mail server (SMTP) is set up, so the email was only logged', 'error');
      else toast(`${label} sent to ${to.join(', ')}${r.revision ? ` (version ${r.revision})` : ''}`);
      void qc.invalidateQueries({ queryKey: ['emails', path, id] });
      void qc.invalidateQueries({ queryKey: ['records'] });
      void qc.invalidateQueries({ queryKey: ['feature', 'quote-versions', id] });
      onClose();
    },
  });
  const fieldErrors = send.error instanceof ApiError ? send.error.fieldErrors() : {};

  return (
    <Dialog open={open} onClose={onClose} title={`Email ${label.toLowerCase()}`} className="max-w-2xl"
      footer={<>
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button loading={send.isPending} disabled={!draft.data || !to.length || !subject.trim() || !message.trim()} onClick={() => send.mutate()}><Mail className="size-4" /> Send</Button>
      </>}>
      <div className="space-y-4 px-5 py-4">
        {draft.isPending ? <Spinner /> : draft.isError ? <ErrorAlert error={draft.error} /> : (
          <>
            {draft.data.missingEmail && <Notice tone="amber" title="No email address on file">Neither the contact nor the account has an email address. Type the customer’s address below.</Notice>}
            <Field label="To" required error={fieldErrors.to}>
              {(p) => (
                <div className="flex items-start gap-2">
                  <div className="flex-1"><RecipientInput id={p.id} value={to} onChange={setTo} placeholder="customer@company.com" invalid={!!fieldErrors.to} /></div>
                  {!showCc && <Button variant="ghost" size="sm" onClick={() => setShowCc(true)}>Cc</Button>}
                </div>
              )}
            </Field>
            {showCc && <Field label="Cc" error={fieldErrors.cc}>{(p) => <RecipientInput id={p.id} value={cc} onChange={setCc} />}</Field>}
            <Field label="Subject" required error={fieldErrors.subject}>{(p) => <Input {...p} value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />}</Field>
            <Field label="Message" required error={fieldErrors.message}>{(p) => <Textarea {...p} rows={10} value={message} maxLength={10000} onChange={(e) => setMessage(e.target.value)} />}</Field>
            <TemplateSelect module={path === 'quotes' ? 'QUOTE' : 'INVOICE'} value={templateId} onChange={setTemplateId} />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-700"><Paperclip className="size-4 text-slate-500" aria-hidden />{draft.data.attachment.filename.replace(/\.pdf$/, '')}{path === 'quotes' ? '-v…' : ''}.pdf</span>
              <span className="text-xs text-slate-500">
                {path === 'quotes' ? 'The latest version, or a new one if the quote or the template changed since.' : 'Proforma invoice PDF.'} Replies go to {draft.data.replyTo}.
              </span>
            </div>
          </>
        )}
        <ErrorAlert error={send.error && Object.keys(fieldErrors).length ? null : send.error} />
      </div>
    </Dialog>
  );
}

/** Emails sent from this record, newest first; a row opens to show the message. */
export function EmailsPanel({ path, id }: { path: 'quotes' | 'invoices'; id: string }) {
  const q = useQuery({ queryKey: ['emails', path, id], queryFn: () => api<{ items: SentEmail[] }>(`/${path}/${id}/emails`) });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader title="Emails" />
      {q.isPending ? <Spinner /> : q.isError ? <div className="px-5 pb-4"><ErrorAlert error={q.error} /></div> : q.data.items.length === 0 ? (
        <p className="px-5 pb-6 text-sm text-slate-500">Nothing sent yet. Use <b>Send email</b> to send it to the customer with its PDF.</p>
      ) : (
        <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {q.data.items.map((m) => (
            <li key={m.id}>
              <button type="button" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}
                className="flex w-full cursor-pointer items-start gap-3 px-5 py-3 text-left hover:bg-slate-50">
                {open === m.id ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-slate-400" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 text-slate-400" />}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                    <span className="truncate">{m.subject}</span>
                    {m.status === 'LOGGED' && <Badge tone="amber">Not delivered (no mail server)</Badge>}
                  </p>
                  <p className="truncate text-xs text-slate-500">To {m.toAddresses.join(', ')}{m.ccAddresses.length ? ` · Cc ${m.ccAddresses.join(', ')}` : ''}</p>
                </div>
                <div className="shrink-0 text-right text-xs text-slate-500">
                  <p title={formatDateTime(m.sentAt)}>{timeAgo(m.sentAt)}</p>
                  {m.sentBy?.name && <p>by {m.sentBy.name}</p>}
                </div>
              </button>
              {open === m.id && (
                <div className="space-y-2 px-12 pb-4">
                  <p className="whitespace-pre-wrap text-sm text-slate-700">{m.body}</p>
                  {m.attachments.map((a) => (
                    <p key={a.filename} className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-600">
                      <Paperclip className="size-3.5" aria-hidden />{a.filename} · {Math.max(1, Math.round(a.size / 1024))} KB
                    </p>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
