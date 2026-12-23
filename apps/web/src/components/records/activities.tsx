import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, ChevronRight, CircleCheckBig, Clock, MapPin, NotebookPen, Pencil, Phone, PhoneCall, Plus, Repeat, Trash2, UserRound, Users, Video, X } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { LookupInput } from '@/components/records/LookupInput';
import { useToast } from '@/components/Toast';
import { Avatar, Badge, Button, Card, CardHeader, Dialog, ErrorAlert, Input, Select, Spinner, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { lookupText, statusTone } from '@/lib/fields';
import { formatCalendarDate, timeAgo } from '@/lib/format';
import { useModuleMeta } from '@/lib/meta';
import type { FieldMeta, ListPage, ModuleMeta, RecordRow } from '@/lib/types';
import { cn } from '@/lib/utils';

type Values = Record<string, unknown>;

// ───────────── Forms: who and what ─────────────

/**
 * One picker for a group of lookups (a task's contact or lead; the account, deal or document it is about): choose
 * the kind, then the record. Picking clears the group's other links; the server links a deal's account by itself.
 */
export function LinkPicker({ fields, values, record, onChange, control }: {
  fields: FieldMeta[]; values: Values; record: Values; onChange: (patch: Values) => void;
  control: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string };
}) {
  const filled = fields.filter((f) => values[f.name]);
  const current = filled.find((f) => f.name !== 'accountId') ?? filled[0];
  const [picked, setPicked] = useState<string>(current?.name ?? fields[0]!.name);
  const field = fields.find((f) => f.name === (current?.name ?? picked)) ?? fields[0]!;
  const clearAll = () => Object.fromEntries(fields.map((f) => [f.name, null]));
  const relation = field.lookup?.relation;
  return (
    <div className="flex gap-2">
      <Select aria-label="Kind of record" className="w-36 shrink-0" value={field.name}
        onChange={(e) => { setPicked(e.target.value); if (filled.length) onChange(clearAll()); }}>
        {fields.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
      </Select>
      <div className="min-w-0 flex-1">
        <LookupInput key={field.name} id={control.id} invalid={control['aria-invalid']} describedBy={control['aria-describedby']}
          target={field.lookup!.module} path={field.lookup!.path} value={values[field.name] as string | null}
          text={relation ? lookupText(record[relation]) : ''} placeholder={`Search ${field.label.toLowerCase()}s…`}
          onChange={(id) => onChange({ ...clearAll(), [field.name]: id })} />
      </div>
    </div>
  );
}

// ───────────── Meeting participants ─────────────

export interface Participant { kind: 'USER' | 'CONTACT' | 'LEAD'; id: string; name: string; email?: string | null }
const KIND_LABEL: Record<Participant['kind'], string> = { USER: 'User', CONTACT: 'Contact', LEAD: 'Lead' };
const KIND_TARGET: Record<Participant['kind'], { module: string; path: string | null }> = {
  USER: { module: 'USER', path: null }, CONTACT: { module: 'CONTACT', path: 'contacts' }, LEAD: { module: 'LEAD', path: 'leads' },
};

/** Who attends: users of the organisation (they can then open the meeting), contacts and leads. */
export function ParticipantsEditor({ value, onChange }: { value: Participant[]; onChange: (v: Participant[]) => void }) {
  const [kind, setKind] = useState<Participant['kind']>('USER');
  const [resetKey, setResetKey] = useState(0);
  const add = (id: string | null, text?: string, sub?: string) => {
    if (!id) return;
    if (!value.some((p) => p.kind === kind && p.id === id)) onChange([...value, { kind, id, name: text ?? id, email: sub ?? null }]);
    setResetKey((k) => k + 1);
  };
  return (
    <div className="space-y-3">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Participants">
          {value.map((p) => (
            <li key={`${p.kind}:${p.id}`} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 py-1 pr-1.5 pl-1 text-sm text-slate-800 ring-1 ring-slate-200 ring-inset">
              <Avatar name={p.name} size="xs" />
              <span>{p.name}</span>
              <span className="text-xs text-slate-500">{KIND_LABEL[p.kind]}</span>
              <button type="button" aria-label={`Remove ${p.name}`} className="grid size-5 cursor-pointer place-items-center rounded-full text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                onClick={() => onChange(value.filter((x) => !(x.kind === p.kind && x.id === p.id)))}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Select aria-label="Participant type" className="w-32 shrink-0" value={kind} onChange={(e) => { setKind(e.target.value as Participant['kind']); setResetKey((k) => k + 1); }}>
          {(Object.keys(KIND_LABEL) as Participant['kind'][]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Select>
        <div className="min-w-0 flex-1">
          <LookupInput key={`${kind}-${resetKey}`} target={KIND_TARGET[kind].module} path={KIND_TARGET[kind].path} value={null}
            placeholder={`Add a ${KIND_LABEL[kind].toLowerCase()}…`} onChange={(id, o) => add(id, o?.text, o?.sub)} />
        </div>
      </div>
      <p className="text-xs text-slate-500">Invited users can open the meeting even if it is not theirs.</p>
    </div>
  );
}

/** The meeting's attendees on its detail page. */
export function ParticipantsCard({ row }: { row: RecordRow }) {
  const list = (row.participants as Participant[] | undefined) ?? [];
  const path = (p: Participant) => (p.kind === 'CONTACT' ? 'contacts' : p.kind === 'LEAD' ? 'leads' : null);
  return (
    <Card>
      <CardHeader title={`Participants (${list.length})`} icon={<Users />} />
      {!list.length ? <p className="px-5 py-4 text-sm text-slate-500">Nobody invited yet. Edit the meeting to add people.</p> : (
        <ul className="divide-y divide-slate-100">
          {list.map((p) => (
            <li key={`${p.kind}:${p.id}`} className="flex items-center gap-3 px-5 py-2.5 text-sm">
              <Avatar name={p.name} size="sm" />
              <div className="min-w-0 flex-1">
                {path(p) ? <Link to={`/${path(p)}/${p.id}`} className="font-medium text-slate-900 hover:text-brand-700">{p.name}</Link> : <span className="font-medium text-slate-900">{p.name}</span>}
                {p.email && <div className="truncate text-xs text-slate-500">{p.email}</div>}
              </div>
              <Badge tone="slate">{KIND_LABEL[p.kind]}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────── A record's activities ─────────────

const IST = { timeZone: 'Asia/Kolkata' } as const;
export const formatWhen = (iso: unknown, allDay?: unknown) => {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  return allDay
    ? d.toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' })
    : d.toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const isOverdue = (t: RecordRow) => t.status !== 'Completed' && typeof t.dueDate === 'string' && t.dueDate < today();
export const isOpenTask = (t: RecordRow) => t.status !== 'Completed';
export const isOpenMeeting = (m: RecordRow, now = Date.now()) => m.status === 'Planned' && new Date(String(m.endsAt)).getTime() >= now;
export const isOpenCall = (c: RecordRow) => c.status === 'Scheduled';
const repeats = (r: RecordRow) => typeof r.repeat === 'string' && r.repeat !== 'Never';

type ActivityKind = 'TASK' | 'MEETING' | 'CALL';
const ACTIVITY_PATH: Record<ActivityKind, string> = { TASK: 'tasks', MEETING: 'meetings', CALL: 'calls' };
const ACTIVITY_SORT: Record<ActivityKind, string> = { TASK: 'dueDate', MEETING: '-startsAt', CALL: '-startsAt' };

/** Query string that starts a task or meeting already linked to this record (and its contact or account). */
export function activityNewParams(field: string, row: RecordRow, title: string): string {
  const p = new URLSearchParams({ [field]: row.id, [`${field}__text`]: title });
  const carry = (name: string, relation: string) => {
    const text = lookupText(row[relation]);
    if (typeof row[name] === 'string' && row[name] && text) { p.set(name, row[name] as string); p.set(`${name}__text`, text); }
  };
  if (field === 'contactId') carry('accountId', 'account');
  else if (field !== 'leadId') carry('contactId', 'contact');
  return p.toString();
}

function useActivities(kind: ActivityKind, field: string, id: string, enabled: boolean) {
  const filter = JSON.stringify([{ field, op: 'eq', value: id }]);
  return useQuery({
    queryKey: ['records', kind, 'activities', field, id],
    queryFn: ({ signal }) => api<ListPage>(`/${ACTIVITY_PATH[kind]}`, { query: { filter, limit: 100, sort: ACTIVITY_SORT[kind] }, signal }),
    enabled,
  });
}

/** Mark a task complete (or open again) from a list. */
export function useCompleteTask() {
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ task, done }: { task: RecordRow; done: boolean }) =>
      api<RecordRow>(`/tasks/${task.id}`, { method: 'PATCH', body: { status: done ? 'Completed' : 'Not Started' }, headers: { 'If-Match': `"${String(task.version)}"` } }),
    onSuccess: async (_r, v) => { await queryClient.invalidateQueries({ queryKey: ['records'] }); toast(v.done ? 'Task completed' : 'Task reopened'); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not update the task', 'error'),
  });
}

export function TaskCheck({ task, disabled }: { task: RecordRow; disabled?: boolean }) {
  const complete = useCompleteTask();
  const done = task.status === 'Completed';
  return (
    <button type="button" role="checkbox" aria-checked={done} disabled={disabled || complete.isPending}
      aria-label={done ? `Reopen ${String(task.subject)}` : `Mark ${String(task.subject)} complete`}
      onClick={() => complete.mutate({ task, done: !done })}
      className={cn('grid size-5 shrink-0 cursor-pointer place-items-center rounded-full border transition-colors disabled:cursor-default disabled:opacity-60',
        done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 text-transparent hover:border-emerald-500 hover:text-emerald-500')}>
      {complete.isPending ? <Spinner className="size-3" /> : <Check className="size-3.5" strokeWidth={3} />}
    </button>
  );
}

function ActivityRow({ row, kind, canEdit }: { row: RecordRow; kind: ActivityKind; canEdit: boolean }) {
  const owner = lookupText(row.owner);
  const status = String(row.status ?? '');
  return (
    <li className="flex items-start gap-3 px-5 py-3 text-sm">
      {kind === 'TASK' ? <TaskCheck task={row} disabled={!canEdit} />
        : kind === 'CALL' ? <Phone className="mt-0.5 size-5 shrink-0 text-sky-500" aria-hidden />
        : <CalendarDays className="mt-0.5 size-5 shrink-0 text-violet-500" aria-hidden />}
      <div className="min-w-0 flex-1">
        <Link to={`/${ACTIVITY_PATH[kind]}/${row.id}`}
          className={cn('font-medium text-slate-900 hover:text-brand-700', kind === 'TASK' && status === 'Completed' && 'text-slate-500 line-through')}>
          {String(kind === 'MEETING' ? row.title : row.subject)}
        </Link>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
          {kind === 'TASK'
            ? row.dueDate ? <span className={cn(isOverdue(row) && 'font-medium text-red-600')}>Due {formatCalendarDate(String(row.dueDate))}{isOverdue(row) ? ' · overdue' : ''}</span> : <span>No due date</span>
            : <span>{formatWhen(row.startsAt, row.allDay)}</span>}
          {kind === 'MEETING' && typeof row.location === 'string' && row.location && <span className="inline-flex items-center gap-1"><MapPin className="size-3" />{row.location}</span>}
          {kind === 'MEETING' && typeof row.meetingLink === 'string' && row.meetingLink && (
            <a href={row.meetingLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>
              <Video className="size-3" />Join{typeof row.onlinePlatform === 'string' && row.onlinePlatform ? ` (${row.onlinePlatform})` : ''}
            </a>
          )}
          {kind === 'CALL' && <span>{[row.callType, row.durationMinutes != null ? `${String(row.durationMinutes)} min` : null, row.result].filter(Boolean).join(' · ')}</span>}
          {repeats(row) && <span className="inline-flex items-center gap-1" title={`Repeats ${String(row.repeat).toLowerCase()}`}><Repeat className="size-3" />{String(row.repeat)}</span>}
          {owner && <span className="inline-flex items-center gap-1"><UserRound className="size-3" />{owner}</span>}
        </div>
      </div>
      {status && <Badge tone={statusTone(status)}>{status}</Badge>}
    </li>
  );
}

/**
 * A record's tasks and meetings (Zoho's Open and Closed Activities): what is still to do first, done and past
 * ones below, with New task and New meeting already linked to this record.
 */
export function ActivitiesPanel({ meta, row, title }: { meta: ModuleMeta; row: RecordRow; title: string }) {
  const field = meta.features.activities!;
  const taskMeta = useModuleMeta('TASK');
  const meetingMeta = useModuleMeta('MEETING');
  const callMeta = useModuleMeta('CALL');
  const tasks = useActivities('TASK', field, row.id, !!taskMeta.data);
  const meetings = useActivities('MEETING', field, row.id, !!meetingMeta.data);
  const calls = useActivities('CALL', field, row.id, !!callMeta.data);
  const now = Date.now();
  const items = [
    ...(tasks.data?.items ?? []).map((r) => ({ kind: 'TASK' as const, row: r, open: isOpenTask(r), at: String(r.dueDate ?? '9999') })),
    ...(meetings.data?.items ?? []).map((r) => ({ kind: 'MEETING' as const, row: r, open: isOpenMeeting(r, now), at: String(r.startsAt ?? '') })),
    ...(calls.data?.items ?? []).map((r) => ({ kind: 'CALL' as const, row: r, open: isOpenCall(r), at: String(r.startsAt ?? '') })),
  ];
  const metaOf = { TASK: taskMeta.data, MEETING: meetingMeta.data, CALL: callMeta.data };
  const open = items.filter((i) => i.open).sort((a, b) => a.at.localeCompare(b.at));
  const closed = items.filter((i) => !i.open).sort((a, b) => b.at.localeCompare(a.at));
  // After saving, the form comes back here, to this record's Activities tab.
  const params = `${activityNewParams(field, row, title)}&${new URLSearchParams({ returnTo: `/${meta.path}/${row.id}?tab=activities` })}`;
  const error = tasks.error ?? meetings.error ?? calls.error;
  if (taskMeta.isError && meetingMeta.isError && callMeta.isError) return <Card className="px-5 py-4 text-sm text-slate-500">Your profile does not include tasks, meetings or calls.</Card>;
  const logCall = new URLSearchParams(params);
  logCall.set('status', 'Completed');
  logCall.set('startsAt', new Date().toISOString());

  const link = 'inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline';
  const columns: { kind: ActivityKind; title: string; icon: ReactNode; closedLabel: string; empty: string; actions: ReactNode }[] = [
    {
      kind: 'TASK', title: 'Tasks', icon: <CircleCheckBig />, closedLabel: 'Completed', empty: 'No open tasks.',
      actions: taskMeta.data?.can.create && <Link to={`/tasks/new?${params}`} className={link}><Plus className="size-4" />New</Link>,
    },
    {
      kind: 'MEETING', title: 'Meetings', icon: <CalendarDays />, closedLabel: 'Past', empty: 'No meetings coming up.',
      actions: meetingMeta.data?.can.create && <Link to={`/meetings/new?${params}`} className={link}><Plus className="size-4" />New</Link>,
    },
    {
      kind: 'CALL', title: 'Calls', icon: <Phone />, closedLabel: 'Logged', empty: 'No calls scheduled.',
      actions: callMeta.data?.can.create && <>
        <Link to={`/calls/new?${logCall}`} title="Log a call that happened" className={link}><PhoneCall className="size-4" />Log</Link>
        <Link to={`/calls/new?${params}`} title="Schedule a call" className={link}><Clock className="size-4" />Schedule</Link>
      </>,
    },
  ];
  const shown = columns.filter((c) => metaOf[c.kind]);
  const list = (rows: typeof items) => (
    <ul className="divide-y divide-slate-100">
      {rows.map((i) => <ActivityRow key={i.kind + i.row.id} row={i.row} kind={i.kind} canEdit={!!metaOf[i.kind]?.can.edit} />)}
    </ul>
  );
  if (error) return <ErrorAlert error={error} />;
  // One column per kind (side by side on wide screens): what is open first, then the done or past ones, folded away.
  return (
    <div className={cn('grid grid-cols-1 items-start gap-5', shown.length === 3 ? 'xl:grid-cols-3' : shown.length === 2 && 'lg:grid-cols-2')}>
      {shown.map((c) => {
        const mine = c.kind === 'TASK' ? tasks : c.kind === 'MEETING' ? meetings : calls;
        const openRows = open.filter((i) => i.kind === c.kind);
        const closedRows = closed.filter((i) => i.kind === c.kind);
        return (
          <Card key={c.kind} className="min-w-0">
            <CardHeader title={`${c.title}${mine.isPending ? '' : ` (${openRows.length})`}`} icon={c.icon} actions={c.actions || undefined} />
            {mine.isPending ? <Spinner className="m-4" /> : (
              <>
                {openRows.length ? list(openRows) : <p className="px-5 py-4 text-sm text-slate-500">{c.empty}</p>}
                {closedRows.length > 0 && (
                  <details className="group border-t border-slate-100" open={!openRows.length}>
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 px-5 py-2.5 text-xs font-medium text-slate-500 hover:text-slate-800">
                      <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />{c.closedLabel} ({closedRows.length})
                    </summary>
                    <div className="bg-slate-50/50">{list(closedRows)}</div>
                  </details>
                )}
              </>
            )}
          </Card>
        );
      })}
    </div>
  );
}

// ───────────── Notes ─────────────

interface Note {
  id: string; title: string | null; body: string; author: { id: string; name: string };
  createdAt: string; updatedAt: string; edited: boolean; can: { edit: boolean; delete: boolean };
}

/** A record's notes (shared by the Notes tab's count and the panel). */
export function useNotes(module: string, recordId: string, enabled = true) {
  return useQuery({
    queryKey: ['notes', module, recordId],
    queryFn: ({ signal }) => api<{ items: Note[]; canAdd: boolean }>('/notes', { query: { module, recordId }, signal }),
    retry: false,
    enabled,
  });
}

/** Notes on a record, newest first: add one at the top, edit or delete your own (or anyone's, if your profile allows). */
export function NotesPanel({ module, recordId }: { module: string; recordId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const key = ['notes', module, recordId];
  const notes = useNotes(module, recordId);
  const [body, setBody] = useState('');
  const [title, setTitle] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: '', body: '' });
  const [deleting, setDeleting] = useState<Note | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: () => api<Note>('/notes', { method: 'POST', body: { module, recordId, title: title.trim() || null, body } }),
    onSuccess: async () => { setBody(''); setTitle(''); await refresh(); toast('Note added'); },
  });
  const save = useMutation({
    mutationFn: (id: string) => api<Note>(`/notes/${id}`, { method: 'PATCH', body: { title: draft.title.trim() || null, body: draft.body } }),
    onSuccess: async () => { setEditing(null); await refresh(); toast('Note saved'); },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/notes/${id}`, { method: 'DELETE' }),
    onSuccess: async () => { setDeleting(null); await refresh(); toast('Note deleted'); },
  });
  if (notes.error && (notes.error as { status?: number }).status === 403) return null; // the profile has no Notes

  const submit = (e: FormEvent) => { e.preventDefault(); if (body.trim()) add.mutate(); };
  return (
    <Card id="notes" className="scroll-mt-4">
      <CardHeader title={`Notes${notes.data ? ` (${notes.data.items.length})` : ''}`} icon={<NotebookPen />} />
      {notes.data?.canAdd && (
        <form onSubmit={submit} className="space-y-2 border-b border-slate-100 px-5 py-4">
          <Input aria-label="Note title" placeholder="Title (optional)" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          <Textarea aria-label="Note" placeholder="Add a note…" rows={3} maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) add.mutate(); }} />
          <ErrorAlert error={add.error} />
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-slate-400">Ctrl + Enter to save</span>
            <Button type="submit" size="sm" loading={add.isPending} disabled={!body.trim()}>Save note</Button>
          </div>
        </form>
      )}
      {notes.isPending ? <Spinner className="m-4" /> : notes.error ? <ErrorAlert error={notes.error} className="m-4" /> : !notes.data.items.length ? (
        <p className="px-5 py-4 text-sm text-slate-500">No notes yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {notes.data.items.map((n) => (
            <li key={n.id} className="flex gap-3 px-5 py-3.5">
              <Avatar name={n.author.name} size="sm" />
              <div className="min-w-0 flex-1">
                {editing === n.id ? (
                  <div className="space-y-2">
                    <Input aria-label="Note title" placeholder="Title (optional)" maxLength={200} value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
                    <Textarea aria-label="Note" rows={3} maxLength={20000} value={draft.body} onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))} />
                    <ErrorAlert error={save.error} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
                      <Button size="sm" loading={save.isPending} disabled={!draft.body.trim()} onClick={() => save.mutate(n.id)}>Save</Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        {n.title && <p className="font-medium text-slate-900">{n.title}</p>}
                        <p className="text-xs text-slate-500">{n.author.name} · <span title={new Date(n.createdAt).toLocaleString('en-IN')}>{timeAgo(n.createdAt)}</span>{n.edited ? ' · edited' : ''}</p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        {n.can.edit && (
                          <Button size="icon" variant="ghost" className="size-7" aria-label="Edit note" onClick={() => { save.reset(); setDraft({ title: n.title ?? '', body: n.body }); setEditing(n.id); }}>
                            <Pencil className="size-3.5" />
                          </Button>
                        )}
                        {n.can.delete && (
                          <Button size="icon" variant="ghost" className="size-7 text-slate-500 hover:text-red-600" aria-label="Delete note" onClick={() => { remove.reset(); setDeleting(n); }}>
                            <Trash2 className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                    <p className="mt-1.5 text-sm whitespace-pre-wrap break-words text-slate-700">{n.body}</p>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!deleting} onClose={() => setDeleting(null)} title="Delete note?"
        footer={<><Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button><Button variant="destructive" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting.id)}>Delete</Button></>}>
        <div className="space-y-3 px-5 py-4">
          <p className="text-sm text-slate-600">The note is deleted for everyone. The record’s timeline keeps a line saying it was deleted.</p>
          <ErrorAlert error={remove.error} />
        </div>
      </Dialog>
    </Card>
  );
}

// ───────────── Dashboard: my activities ─────────────

/** The signed-in user's open tasks (overdue first) and their next meetings and calls, for the dashboard. */
export function MyActivities({ userId }: { userId: string }) {
  const taskMeta = useModuleMeta('TASK');
  const meetingMeta = useModuleMeta('MEETING');
  const callMeta = useModuleMeta('CALL');
  const tasks = useQuery({
    queryKey: ['records', 'TASK', 'mine', userId],
    queryFn: ({ signal }) => api<ListPage>('/tasks', {
      query: { filter: JSON.stringify([{ field: 'ownerId', op: 'eq', value: userId }, { field: 'status', op: 'ne', value: 'Completed' }]), sort: 'dueDate', limit: 8, count: true }, signal,
    }),
    enabled: !!taskMeta.data,
  });
  const from = new Date(Date.now() - 60 * 60_000).toISOString();
  const meetings = useQuery({
    queryKey: ['records', 'MEETING', 'mine', userId],
    queryFn: ({ signal }) => api<ListPage>('/meetings', {
      query: { filter: JSON.stringify([{ field: 'ownerId', op: 'eq', value: userId }, { field: 'status', op: 'eq', value: 'Planned' }, { field: 'endsAt', op: 'gte', value: from }]), sort: 'startsAt', limit: 6, count: true }, signal,
    }),
    enabled: !!meetingMeta.data,
  });
  const calls = useQuery({
    queryKey: ['records', 'CALL', 'mine', userId],
    queryFn: ({ signal }) => api<ListPage>('/calls', {
      query: { filter: JSON.stringify([{ field: 'ownerId', op: 'eq', value: userId }, { field: 'status', op: 'eq', value: 'Scheduled' }, { field: 'startsAt', op: 'gte', value: from }]), sort: 'startsAt', limit: 6 }, signal,
    }),
    enabled: !!callMeta.data,
  });
  if (!taskMeta.data && !meetingMeta.data && !callMeta.data) return null;
  const upcoming = [
    ...(meetings.data?.items ?? []).map((row) => ({ kind: 'MEETING' as const, row })),
    ...(calls.data?.items ?? []).map((row) => ({ kind: 'CALL' as const, row })),
  ].sort((a, b) => String(a.row.startsAt).localeCompare(String(b.row.startsAt))).slice(0, 8);
  const upcomingPending = (meetingMeta.data && meetings.isPending) || (callMeta.data && calls.isPending);
  const upcomingError = meetings.error ?? calls.error;
  const overdue = (tasks.data?.items ?? []).filter(isOverdue).length;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {taskMeta.data && (
        <Card>
          <CardHeader title="My open tasks" icon={<CircleCheckBig />}
            description={tasks.data ? `${tasks.data.total ?? tasks.data.items.length} open${overdue ? ` · ${overdue} overdue` : ''}` : undefined}
            actions={<>
              {taskMeta.data.can.create && <Link to="/tasks/new" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"><Plus className="size-4" /> New</Link>}
              <Link to="/tasks" className="text-sm text-brand-700 hover:underline">All tasks</Link>
            </>} />
          {tasks.isPending ? <Spinner className="m-4" /> : tasks.error ? <ErrorAlert error={tasks.error} className="m-4" /> : !tasks.data.items.length ? (
            <p className="px-5 py-4 text-sm text-slate-500">You are all caught up.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {tasks.data.items.map((t) => {
                const about = lookupText(t.deal) || lookupText(t.account) || lookupText(t.contact) || lookupText(t.lead);
                return (
                  <li key={t.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                    <TaskCheck task={t} disabled={!taskMeta.data!.can.edit} />
                    <div className="min-w-0 flex-1">
                      <Link to={`/tasks/${t.id}`} className="font-medium text-slate-900 hover:text-brand-700">{String(t.subject)}</Link>
                      {about && <div className="truncate text-xs text-slate-500">{about}</div>}
                    </div>
                    <span className={cn('shrink-0 text-xs', isOverdue(t) ? 'font-medium text-red-600' : 'text-slate-500')}>
                      {t.dueDate ? formatCalendarDate(String(t.dueDate)) : 'No date'}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
      {(meetingMeta.data || callMeta.data) && (
        <Card>
          <CardHeader title={meetingMeta.data && callMeta.data ? 'My upcoming meetings and calls' : meetingMeta.data ? 'My upcoming meetings' : 'My upcoming calls'} icon={<CalendarDays />}
            actions={<Link to="/calendar" className="text-sm text-brand-700 hover:underline">Calendar</Link>} />
          {upcomingPending ? <Spinner className="m-4" /> : upcomingError ? <ErrorAlert error={upcomingError} className="m-4" /> : !upcoming.length ? (
            <p className="px-5 py-4 text-sm text-slate-500">Nothing coming up.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {upcoming.map(({ kind, row: m }) => (
                <li key={kind + m.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                  {kind === 'CALL' ? <Phone className="mt-0.5 size-4 shrink-0 text-sky-500" aria-hidden /> : <CalendarDays className="mt-0.5 size-4 shrink-0 text-violet-500" aria-hidden />}
                  <div className="min-w-0 flex-1">
                    <Link to={`/${ACTIVITY_PATH[kind]}/${m.id}`} className="font-medium text-slate-900 hover:text-brand-700">{String(kind === 'CALL' ? m.subject : m.title)}</Link>
                    <div className="truncate text-xs text-slate-500">{[lookupText(m.account) || lookupText(m.contact) || lookupText(m.lead), kind === 'CALL' ? `${String(m.callType)} call` : m.location].filter(Boolean).join(' · ')}</div>
                  </div>
                  <span className="shrink-0 text-xs text-slate-500">{formatWhen(m.startsAt, m.allDay)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
