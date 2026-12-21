import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing, CalendarPlus, CheckCheck, UserPlus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useToast } from '@/components/Toast';
import { Menu } from '@/components/ui';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface AppNotification {
  id: string; kind: 'REMINDER' | 'ASSIGNED' | 'INVITED' | string; title: string; body: string | null;
  module: string | null; recordId: string | null; path: string | null; readAt: string | null; createdAt: string;
}

export const NOTIFICATIONS_KEY = ['notifications'] as const;
const POLL_MS = 60_000;

const KIND_ICON = { REMINDER: BellRing, ASSIGNED: UserPlus, INVITED: CalendarPlus } as const;

/** Shows a desktop notification when the person allowed them and the tab is not in front. */
function desktopAlert(n: AppNotification, open: () => void) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || document.visibilityState === 'visible') return;
  const d = new Notification(n.title, { body: n.body ?? undefined, tag: n.id });
  d.onclick = () => { window.focus(); open(); d.close(); };
}

/**
 * The header bell: reminders, work given to you and meetings you are invited to. It polls every minute; a reminder
 * that arrives while the app is open also shows as a toast (and a desktop notification when allowed).
 */
export function NotificationBell() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: () => api<{ items: AppNotification[]; unread: number }>('/notifications', { query: { limit: 20 } }),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  const markAll = useMutation({
    mutationFn: () => api('/notifications/read-all', { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });

  // New arrivals since the last poll (not the ones already there when the app opened) pop up.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const items = q.data?.items;
    if (!items) return;
    if (seen.current) {
      for (const n of items) {
        if (seen.current.has(n.id) || n.readAt) continue;
        toast(n.title);
        desktopAlert(n, () => { if (n.path) navigate(n.path); markRead.mutate(n.id); });
      }
    }
    seen.current = new Set(items.map((n) => n.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);

  const unread = q.data?.unread ?? 0;
  const items = q.data?.items ?? [];
  const canAsk = typeof Notification !== 'undefined' && Notification.permission === 'default';

  return (
    <Menu
      className="w-[22rem] p-0"
      button={(t, open) => (
        <button type="button" onClick={t} aria-expanded={open} aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
          className="relative cursor-pointer rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900">
          <Bell className="size-5" aria-hidden />
          {unread > 0 && (
            <span className="absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] leading-none font-semibold text-white ring-2 ring-white">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      )}
    >
      {(close) => (
        <div>
          <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2.5">
            <p className="text-sm font-semibold text-slate-900">Notifications</p>
            {unread > 0 && (
              <button type="button" onClick={() => markAll.mutate()} className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-700 hover:text-brand-900">
                <CheckCheck className="size-3.5" aria-hidden /> Mark all read
              </button>
            )}
          </div>
          <ul className="scrollbar-thin max-h-[60vh] overflow-y-auto py-1">
            {q.isLoading && <li className="px-3.5 py-6 text-center text-sm text-slate-500">Loading…</li>}
            {!q.isLoading && !items.length && (
              <li className="px-3.5 py-8 text-center text-sm text-slate-500">
                <Bell className="mx-auto mb-2 size-6 text-slate-300" aria-hidden />
                No notifications yet. Reminders, tasks given to you and meeting invitations show up here.
              </li>
            )}
            {items.map((n) => {
              const Icon = KIND_ICON[n.kind as keyof typeof KIND_ICON] ?? Bell;
              return (
                <li key={n.id}>
                  <button type="button" role="menuitem"
                    onClick={() => { close(); if (!n.readAt) markRead.mutate(n.id); if (n.path) navigate(n.path); }}
                    className={cn('flex w-full cursor-pointer items-start gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50', !n.readAt && 'bg-brand-50/40')}>
                    <span className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full',
                      n.kind === 'REMINDER' ? 'bg-amber-100 text-amber-700' : n.kind === 'INVITED' ? 'bg-sky-100 text-sky-700' : 'bg-brand-100 text-brand-700')}>
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block text-[13px] leading-snug text-slate-800', !n.readAt && 'font-semibold text-slate-900')}>{n.title}</span>
                      {n.body && <span className="mt-0.5 block truncate text-xs text-slate-500">{n.body}</span>}
                      <span className="mt-0.5 block text-[11px] text-slate-400">{timeAgo(n.createdAt)}</span>
                    </span>
                    {!n.readAt && <span className="mt-2 size-2 shrink-0 rounded-full bg-brand-500" aria-label="Unread" />}
                  </button>
                </li>
              );
            })}
          </ul>
          {canAsk && (
            <div className="border-t border-slate-100 px-3.5 py-2.5">
              <button type="button" onClick={() => { void Notification.requestPermission(); close(); }}
                className="cursor-pointer text-xs font-medium text-brand-700 hover:text-brand-900">
                Show reminders on my desktop too
              </button>
            </div>
          )}
        </div>
      )}
    </Menu>
  );
}
