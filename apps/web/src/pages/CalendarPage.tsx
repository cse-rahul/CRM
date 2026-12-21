import { useQueries } from '@tanstack/react-query';
import { CalendarDays, CalendarRange, ChevronLeft, ChevronRight, CircleCheckBig, Phone, Plus, Repeat } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, ErrorAlert, PageHeader, Segmented, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  addDays, dayKey, dayStart, itemsOf, layoutDay, minuteOfDay, monthGrid, shiftMonth, weekDays, type CalItem, type Kind,
} from '@/lib/calendar';
import type { ListPage } from '@/lib/types';
import { cn } from '@/lib/utils';

type View = 'month' | 'week' | 'agenda';
type Scope = 'mine' | 'all';

const KINDS: { kind: Kind; label: string; path: string; field: string; icon: typeof Phone }[] = [
  { kind: 'MEETING', label: 'Meetings', path: 'meetings', field: 'startsAt', icon: CalendarDays },
  { kind: 'CALL', label: 'Calls', path: 'calls', field: 'startsAt', icon: Phone },
  { kind: 'TASK', label: 'Tasks', path: 'tasks', field: 'dueDate', icon: CircleCheckBig },
];
const PATH: Record<Kind, string> = { MEETING: 'meetings', CALL: 'calls', TASK: 'tasks' };

/** Colours by kind: meetings violet, calls sky, tasks emerald (overdue red); done ones muted, projected ones dashed. */
function tone(i: CalItem): string {
  if (i.done) return 'border-slate-200 bg-slate-50 text-slate-400 line-through';
  if (i.overdue) return 'border-red-200 bg-red-50 text-red-700';
  const base = { MEETING: 'border-violet-200 bg-violet-50 text-violet-800', CALL: 'border-sky-200 bg-sky-50 text-sky-800', TASK: 'border-emerald-200 bg-emerald-50 text-emerald-800' }[i.kind];
  return cn(base, i.projected && 'border-dashed bg-white');
}
const DOT: Record<Kind, string> = { MEETING: 'bg-violet-500', CALL: 'bg-sky-500', TASK: 'bg-emerald-500' };

const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
const monthTitle = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const dayTitle = (key: string, opts: Intl.DateTimeFormatOptions) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...opts });
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOUR_PX = 48;

/** A new meeting at an hour of a day (10:00 when only the day is known). */
function newMeetingAt(day: string, hour = 10): string {
  const start = new Date(dayStart(day).getTime() + hour * 3600_000);
  const back = `${window.location.pathname}${window.location.search}`;
  return `/meetings/new?${new URLSearchParams({ startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3600_000).toISOString(), returnTo: back })}`;
}

function ItemLabel({ i, compact }: { i: CalItem; compact?: boolean }) {
  const Icon = KINDS.find((k) => k.kind === i.kind)!.icon;
  return (
    <>
      <Icon className="size-3 shrink-0" aria-hidden />
      {i.start && !compact && <span className="shrink-0 tabular-nums opacity-80">{time.format(i.start)}</span>}
      <span className="truncate">{i.title}</span>
      {i.projected && <Repeat className="size-3 shrink-0 opacity-70" aria-label="Repeats" />}
    </>
  );
}

function Chip({ i }: { i: CalItem }) {
  const title = `${i.title}${i.start ? ` · ${time.format(i.start)}` : ''}${i.projected ? ' (upcoming repeat)' : ''}`;
  return (
    <Link to={`/${PATH[i.kind]}/${i.id}`} title={title}
      className={cn('flex min-w-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11.5px] leading-tight font-medium hover:brightness-95', tone(i))}>
      <ItemLabel i={i} />
    </Link>
  );
}

/**
 * Meetings, calls and tasks on a calendar: month, week (by the hour) and agenda. Repeating ones show their coming
 * occurrences, dashed, until the server makes them. Days are IST days; weeks start on Monday.
 */
export function CalendarPage() {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = dayKey(new Date());
  const small = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches;
  const view = (params.get('view') as View | null) ?? (small ? 'agenda' : 'month');
  const anchor = params.get('date') ?? today;
  const scope = (params.get('scope') as Scope | null) ?? 'mine';
  const visible = KINDS.filter((k) => can(k.kind, 'view'));
  const [hidden, setHidden] = useState<Kind[]>([]);
  const set = (patch: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(patch)) n.set(k, v); return n; }, { replace: true });

  const days = view === 'month' ? monthGrid(anchor) : view === 'week' ? weekDays(anchor) : Array.from({ length: 14 }, (_, i) => addDays(anchor, i));
  const from = days[0]!;
  const to = days[days.length - 1]!;

  // Each kind: what falls in the range, and the repeating series that started before it (for their projections).
  const queries = useQueries({
    queries: visible.flatMap((k) => {
      const owner = scope === 'mine' && user ? [{ field: 'ownerId', op: 'eq', value: user.id }] : [];
      const range = k.kind === 'TASK'
        ? [{ field: 'dueDate', op: 'gte', value: from }, { field: 'dueDate', op: 'lte', value: to }]
        : [{ field: 'startsAt', op: 'gte', value: dayStart(from).toISOString() }, { field: 'startsAt', op: 'lt', value: dayStart(addDays(to, 1)).toISOString() }];
      const before = k.kind === 'TASK' ? { field: 'dueDate', op: 'lt', value: from } : { field: 'startsAt', op: 'lt', value: dayStart(from).toISOString() };
      const q = (name: string, filter: object[]) => ({
        queryKey: ['records', k.kind, 'calendar', name, scope, from, to],
        queryFn: ({ signal }: { signal: AbortSignal }) => api<ListPage>(`/${k.path}`, { query: { filter: JSON.stringify([...owner, ...filter]), limit: 200, sort: k.field }, signal }),
      });
      return [{ kind: k.kind, ...q('range', range) }, { kind: k.kind, ...q('series', [{ field: 'repeat', op: 'ne', value: 'Never' }, before]) }];
    }),
  });
  const loading = queries.some((q) => q.isPending);
  const error = queries.find((q) => q.error)?.error;
  const truncated = queries.some((q) => q.data?.nextCursor);

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: CalItem[] = [];
    visible.forEach((k, idx) => {
      if (hidden.includes(k.kind)) return;
      for (const q of [queries[idx * 2], queries[idx * 2 + 1]]) {
        for (const row of q?.data?.items ?? []) {
          for (const it of itemsOf(k.kind, row, from, to, today)) if (!seen.has(it.key)) { seen.add(it.key); out.push(it); }
        }
      }
    });
    return out.sort((a, b) => a.day.localeCompare(b.day) || (a.start ? 1 : 0) - (b.start ? 1 : 0) || (a.start?.getTime() ?? 0) - (b.start?.getTime() ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queries.map((q) => q.dataUpdatedAt).join(), hidden.join(), from, to, today]);
  const byDay = useMemo(() => {
    const m = new Map<string, CalItem[]>();
    for (const i of items) m.set(i.day, [...(m.get(i.day) ?? []), i]);
    return m;
  }, [items]);

  const step = (n: number) => set({ date: view === 'month' ? shiftMonth(anchor, n) : addDays(anchor, n * (view === 'week' ? 7 : 14)) });
  const title = view === 'month' ? monthTitle(anchor)
    : `${dayTitle(from, { day: 'numeric', month: 'short' })} – ${dayTitle(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const canCreateMeeting = can('MEETING', 'create');
  // New ones made from here come back to this view.
  const back = new URLSearchParams({ returnTo: `/calendar?${params}` }).toString();

  return (
    <div className="mx-auto max-w-[1400px] p-4 sm:p-6">
      <PageHeader title="Calendar" icon={<CalendarRange />} description="Your meetings, calls and tasks, with what repeats."
        actions={<>
          {can('MEETING', 'create') && <Button size="sm" variant="outline" onClick={() => navigate(`/meetings/new?${back}`)}><Plus className="size-4" /> Meeting</Button>}
          {can('CALL', 'create') && <Button size="sm" variant="outline" onClick={() => navigate(`/calls/new?${back}`)}><Plus className="size-4" /> Call</Button>}
          {can('TASK', 'create') && <Button size="sm" variant="outline" onClick={() => navigate(`/tasks/new?${back}`)}><Plus className="size-4" /> Task</Button>}
        </>} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="outline" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft className="size-4" /></Button>
          <Button size="icon-sm" variant="outline" aria-label="Next" onClick={() => step(1)}><ChevronRight className="size-4" /></Button>
          <Button size="sm" variant="outline" onClick={() => set({ date: today })}>Today</Button>
        </div>
        <h2 className="mr-auto min-w-0 px-1 text-base font-semibold text-slate-900" aria-live="polite">{title}</h2>
        <Segmented label="Whose" value={scope} onChange={(v) => set({ scope: v })} items={[{ id: 'mine', label: 'Mine' }, { id: 'all', label: 'Everyone' }]} />
        <Segmented label="View" value={view} onChange={(v) => set({ view: v })}
          items={[{ id: 'month', label: 'Month' }, { id: 'week', label: 'Week' }, { id: 'agenda', label: 'Agenda' }]} />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Show">
        {visible.map((k) => {
          const on = !hidden.includes(k.kind);
          return (
            <button key={k.kind} type="button" aria-pressed={on}
              onClick={() => setHidden((h) => (on ? [...h, k.kind] : h.filter((x) => x !== k.kind)))}
              className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition-colors',
                on ? 'border-slate-300 bg-white text-slate-800' : 'border-slate-200 bg-slate-50 text-slate-400 line-through')}>
              <span className={cn('size-2 rounded-full', on ? DOT[k.kind] : 'bg-slate-300')} aria-hidden />{k.label}
            </button>
          );
        })}
        <span className="inline-flex items-center gap-1 text-slate-500"><Repeat className="size-3" aria-hidden /> dashed: upcoming repeat</span>
        {loading && <Spinner className="size-4" />}
        {truncated && <span className="text-amber-700">Showing the first 200 of a kind. Pick Mine or a shorter view to see all.</span>}
      </div>

      {error ? <ErrorAlert error={error} /> : !visible.length ? (
        <Card className="px-5 py-8 text-center text-sm text-slate-500">Your profile does not include meetings, calls or tasks.</Card>
      ) : view === 'month' ? (
        <MonthView days={days} anchor={anchor} today={today} byDay={byDay} canCreate={canCreateMeeting}
          onMore={(day) => set({ view: 'week', date: day })} />
      ) : view === 'week' ? (
        <WeekView days={days} today={today} byDay={byDay} canCreate={canCreateMeeting} />
      ) : (
        <AgendaView days={days} today={today} byDay={byDay} loading={loading} />
      )}
    </div>
  );
}

function MonthView({ days, anchor, today, byDay, canCreate, onMore }: {
  days: string[]; anchor: string; today: string; byDay: Map<string, CalItem[]>; canCreate: boolean; onMore: (day: string) => void;
}) {
  const month = anchor.slice(0, 7);
  return (
    <Card className="overflow-hidden">
      <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-center text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
        {WEEKDAYS.map((d) => <div key={d} className="py-2">{d}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day, idx) => {
          const list = byDay.get(day) ?? [];
          const shown = list.slice(0, 3);
          const isToday = day === today;
          return (
            <div key={day} className={cn('group relative min-h-[4rem] border-slate-100 md:min-h-[6.5rem] p-1 sm:p-1.5', idx % 7 !== 6 && 'border-r', idx < 35 && 'border-b',
              day.slice(0, 7) !== month && 'bg-slate-50/60')}>
              <div className="mb-1 flex items-center justify-between">
                <span className={cn('grid size-6 place-items-center rounded-full text-xs tabular-nums',
                  isToday ? 'bg-brand-600 font-semibold text-white' : day.slice(0, 7) === month ? 'text-slate-700' : 'text-slate-400')}>
                  {Number(day.slice(8))}
                </span>
                {canCreate && (
                  <Link to={newMeetingAt(day)} aria-label={`New meeting on ${dayTitle(day, { day: 'numeric', month: 'long' })}`}
                    className="grid size-6 place-items-center rounded text-slate-400 opacity-0 group-hover:opacity-100 hover:bg-slate-100 hover:text-brand-700 focus:opacity-100 max-md:hidden">
                    <Plus className="size-3.5" />
                  </Link>
                )}
              </div>
              <div className="hidden space-y-0.5 md:block">
                {shown.map((i) => <Chip key={i.key} i={i} />)}
                {list.length > shown.length && (
                  <button type="button" onClick={() => onMore(day)} className="cursor-pointer px-1 text-[11px] font-medium text-slate-500 hover:text-brand-700">
                    +{list.length - shown.length} more
                  </button>
                )}
              </div>
              {/* Phones: dots, and a tap opens the week. */}
              {list.length > 0 && (
                <button type="button" onClick={() => onMore(day)} aria-label={`${list.length} on ${dayTitle(day, { day: 'numeric', month: 'long' })}`}
                  className="flex cursor-pointer flex-wrap gap-0.5 px-1 md:hidden">
                  {list.slice(0, 6).map((i) => <span key={i.key} className={cn('size-1.5 rounded-full', i.done ? 'bg-slate-300' : i.overdue ? 'bg-red-500' : DOT[i.kind])} />)}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function WeekView({ days, today, byDay, canCreate }: { days: string[]; today: string; byDay: Map<string, CalItem[]>; canCreate: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 8 * HOUR_PX; }, []);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const cols = 'grid grid-cols-[3.25rem_repeat(7,minmax(5.5rem,1fr))]';
  return (
    <Card className="overflow-x-auto">
      <div className="min-w-[42rem]">
        <div className={cn(cols, 'border-b border-slate-200 bg-slate-50')}>
          <div />
          {days.map((d) => (
            <div key={d} className="border-l border-slate-100 px-2 py-2 text-center">
              <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{dayTitle(d, { weekday: 'short' })}</p>
              <p className={cn('mx-auto mt-0.5 grid size-7 place-items-center rounded-full text-sm tabular-nums', d === today ? 'bg-brand-600 font-semibold text-white' : 'text-slate-800')}>{Number(d.slice(8))}</p>
            </div>
          ))}
        </div>
        {/* Tasks and all-day meetings. */}
        <div className={cn(cols, 'border-b border-slate-200')}>
          <div className="px-1 py-1.5 text-right text-[10px] text-slate-400">All day</div>
          {days.map((d) => (
            <div key={d} className="min-h-9 space-y-0.5 border-l border-slate-100 p-1">
              {(byDay.get(d) ?? []).filter((i) => !i.start).map((i) => <Chip key={i.key} i={i} />)}
            </div>
          ))}
        </div>
        <div ref={scroller} className="scrollbar-thin relative max-h-[34rem] overflow-y-auto">
          <div className={cn(cols, 'relative')} style={{ height: 24 * HOUR_PX }}>
            <div className="relative">
              {Array.from({ length: 24 }, (_, h) => (
                <span key={h} className="absolute right-1.5 -translate-y-1/2 text-[10px] text-slate-400 tabular-nums" style={{ top: h * HOUR_PX }}>
                  {h === 0 ? '' : time.format(new Date(dayStart(today).getTime() + h * 3600_000)).replace(':00', '')}
                </span>
              ))}
            </div>
            {days.map((d) => {
              const timed = (byDay.get(d) ?? []).filter((i) => i.start);
              const lanes = layoutDay(timed);
              return (
                <div key={d} className="relative border-l border-slate-100">
                  {Array.from({ length: 24 }, (_, h) => (
                    <button key={h} type="button" tabIndex={-1} aria-hidden disabled={!canCreate}
                      onClick={() => navigate(newMeetingAt(d, h))}
                      className={cn('absolute inset-x-0 block border-t border-slate-100', canCreate && 'cursor-pointer hover:bg-brand-50/40')}
                      style={{ top: h * HOUR_PX, height: HOUR_PX }} />
                  ))}
                  {d === today && (
                    <div className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-red-500" style={{ top: (minuteOfDay(now) / 60) * HOUR_PX }}>
                      <span className="absolute -top-[5px] -left-[5px] size-2 rounded-full bg-red-500" />
                    </div>
                  )}
                  {timed.map((i) => {
                    const l = lanes.get(i.key) ?? { lane: 0, lanes: 1 };
                    const top = (minuteOfDay(i.start!) / 60) * HOUR_PX;
                    const minutes = (i.end!.getTime() - i.start!.getTime()) / 60_000;
                    // Short calls still get a readable line.
                    const height = Math.max(22, Math.min((minutes / 60) * HOUR_PX, 24 * HOUR_PX - top) - 2);
                    return (
                      <Link key={i.key} to={`/${PATH[i.kind]}/${i.id}`} title={`${i.title} · ${time.format(i.start!)}–${time.format(i.end!)}`}
                        className={cn('absolute z-[5] overflow-hidden rounded-md border px-1.5 py-0.5 text-[11px] leading-tight font-medium shadow-xs hover:z-20 hover:brightness-95', tone(i))}
                        style={{ top: top + 1, height, left: `calc(${(l.lane / l.lanes) * 100}% + 2px)`, width: `calc(${100 / l.lanes}% - 4px)` }}>
                        <span className="flex items-center gap-1"><ItemLabel i={i} compact /></span>
                        {height > 30 && <span className="block truncate opacity-75">{time.format(i.start!)}{i.kind === 'MEETING' && typeof i.row.location === 'string' && i.row.location ? ` · ${i.row.location}` : ''}</span>}
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Card>
  );
}

function AgendaView({ days, today, byDay, loading }: { days: string[]; today: string; byDay: Map<string, CalItem[]>; loading: boolean }) {
  const withItems = days.filter((d) => byDay.get(d)?.length);
  if (!withItems.length) {
    return <Card className="px-5 py-10 text-center text-sm text-slate-500">{loading ? 'Loading…' : 'Nothing in these two weeks.'}</Card>;
  }
  return (
    <Card className="divide-y divide-slate-100">
      {withItems.map((d) => (
        <section key={d} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:gap-6 sm:px-5">
          <h3 className={cn('w-32 shrink-0 text-sm font-semibold', d === today ? 'text-brand-700' : 'text-slate-800')}>
            {d === today ? 'Today' : d === addDays(today, 1) ? 'Tomorrow' : dayTitle(d, { weekday: 'short', day: 'numeric', month: 'short' })}
          </h3>
          <ul className="min-w-0 flex-1 space-y-1.5">
            {byDay.get(d)!.map((i) => (
              <li key={i.key}>
                <Link to={`/${PATH[i.kind]}/${i.id}`} className="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-slate-50">
                  <span className="w-16 shrink-0 text-xs text-slate-500 tabular-nums">{i.start ? time.format(i.start) : i.kind === 'TASK' ? 'Due' : 'All day'}</span>
                  <span className={cn('size-2 shrink-0 rounded-full', i.done ? 'bg-slate-300' : i.overdue ? 'bg-red-500' : DOT[i.kind])} aria-hidden />
                  <AgendaText i={i}>{i.title}</AgendaText>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Card>
  );
}

function AgendaText({ i, children }: { i: CalItem; children: ReactNode }) {
  const kind = { MEETING: 'Meeting', CALL: 'Call', TASK: 'Task' }[i.kind];
  return (
    <span className="min-w-0 flex-1">
      <span className={cn('font-medium text-slate-900', i.done && 'text-slate-400 line-through')}>{children}</span>
      <span className="ml-2 text-xs text-slate-500">{kind}{i.overdue ? ' · overdue' : ''}{i.projected ? ' · repeats' : ''}</span>
    </span>
  );
}
