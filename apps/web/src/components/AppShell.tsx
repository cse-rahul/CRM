import {
  Building2, ChevronsLeft, ChevronsRight, ClipboardList, FileText, Handshake, LogOut, Package, Plus, Receipt, Search,
  Settings, Target, UserRound, type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { GlobalSearch } from '@/components/GlobalSearch';
import { useAuth } from '@/lib/auth';
import { useModules } from '@/lib/meta';
import { cn } from '@/lib/utils';

export const MODULE_ICONS: Record<string, LucideIcon> = {
  LEAD: Target, CONTACT: UserRound, ACCOUNT: Building2, DEAL: Handshake, PRODUCT: Package,
  QUOTE: FileText, SALES_ORDER: ClipboardList, INVOICE: Receipt,
};

const GROUPS: { label: string; modules: string[] }[] = [
  { label: 'Sales', modules: ['LEAD', 'CONTACT', 'ACCOUNT', 'DEAL'] },
  { label: 'Inventory & billing', modules: ['PRODUCT', 'QUOTE', 'SALES_ORDER', 'INVOICE'] },
];

const SETTINGS_PERMISSIONS = ['settings.manage', 'users.manage', 'profiles.manage'];

function useClickOutside(onOutside: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onOutside(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [onOutside]);
  return ref;
}

function Menu({ button, children, align = 'right' }: { button: (toggle: () => void, open: boolean) => React.ReactNode; children: (close: () => void) => React.ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => setOpen(false));
  return (
    <div ref={ref} className="relative">
      {button(() => setOpen((o) => !o), open)}
      {open && (
        <div role="menu" className={cn('absolute top-full z-40 mt-1 min-w-52 rounded-md border border-slate-200 bg-white py-1 shadow-lg', align === 'right' ? 'right-0' : 'left-0')}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function AppShell() {
  const { user, logout, can, hasSystem } = useAuth();
  const modules = useModules();
  const navigate = useNavigate();
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('crm.sidebar') === 'collapsed');
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  const byModule = new Map((modules.data ?? []).map((m) => [m.module, m]));
  const showSettings = SETTINGS_PERMISSIONS.some((p) => hasSystem(p));
  const initials = (user?.name ?? '?').split(/\s+/).map((s) => s[0]).slice(0, 2).join('').toUpperCase();

  const toggle = () => {
    setCollapsed((c) => {
      localStorage.setItem('crm.sidebar', c ? 'expanded' : 'collapsed');
      return !c;
    });
  };

  return (
    <div className="flex h-full">
      <aside className={cn('flex shrink-0 flex-col bg-[#1f2b4d] py-3 transition-[width]', collapsed ? 'w-16' : 'w-60')}>
        <div className={cn('mb-4 flex items-center gap-2 px-4', collapsed && 'justify-center px-0')}>
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-500 text-sm font-bold text-white">C</div>
          {!collapsed && <span className="flex-1 font-semibold text-white">CRM</span>}
          {!collapsed && (
            <button type="button" onClick={toggle} aria-label="Collapse sidebar" className="cursor-pointer rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white">
              <ChevronsLeft className="size-4" />
            </button>
          )}
        </div>
        <nav aria-label="Modules" className="flex-1 space-y-4 overflow-y-auto px-2">
          {GROUPS.map((g) => {
            const items = g.modules.map((m) => byModule.get(m)).filter((m): m is NonNullable<typeof m> => !!m);
            if (!items.length) return null;
            return (
              <div key={g.label}>
                {!collapsed && <p className="mb-1 px-3 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">{g.label}</p>}
                <div className="space-y-0.5">
                  {items.map((m) => {
                    const Icon = MODULE_ICONS[m.module] ?? FileText;
                    return (
                      <NavLink
                        key={m.module}
                        to={`/${m.path}`}
                        title={collapsed ? m.plural : undefined}
                        className={({ isActive }) => cn(
                          'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                          collapsed && 'justify-center px-0',
                          isActive ? 'bg-white/15 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white',
                        )}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden />
                        {!collapsed && m.plural}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>
        {collapsed && (
          <button type="button" onClick={toggle} aria-label="Expand sidebar" className="mx-auto mt-2 cursor-pointer rounded p-1.5 text-slate-400 hover:bg-white/10 hover:text-white">
            <ChevronsRight className="size-4" />
          </button>
        )}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col bg-slate-50">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex h-9 w-full max-w-md cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 text-sm text-slate-500 hover:bg-slate-100"
          >
            <Search className="size-4" aria-hidden />
            <span className="flex-1 text-left">Search records</span>
            <kbd className="rounded border border-slate-200 bg-white px-1.5 text-[10px]">{isMac ? '⌘' : 'Ctrl'} K</kbd>
          </button>
          <div className="ml-auto flex items-center gap-1">
            <Menu
              button={(t) => (
                <button type="button" onClick={t} aria-label="Create" className="grid size-9 cursor-pointer place-items-center rounded-md border border-brand-200 text-brand-600 hover:bg-brand-50">
                  <Plus className="size-4" />
                </button>
              )}
            >
              {(close) => (modules.data ?? []).filter((m) => can(m.module, 'create')).map((m) => {
                const Icon = MODULE_ICONS[m.module] ?? FileText;
                return (
                  <button key={m.module} type="button" role="menuitem" onClick={() => { close(); navigate(`/${m.path}/new`); }}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
                    <Icon className="size-4 text-slate-400" aria-hidden /> New {m.label.toLowerCase()}
                  </button>
                );
              })}
            </Menu>
            {showSettings && (
              <Link to="/settings" aria-label="Settings" title="Settings" className="grid size-9 place-items-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800">
                <Settings className="size-5" />
              </Link>
            )}
            <Menu
              button={(t) => (
                <button type="button" onClick={t} aria-label="Account menu" className="ml-1 grid size-9 cursor-pointer place-items-center rounded-full bg-brand-600 text-xs font-semibold text-white">
                  {initials}
                </button>
              )}
            >
              {(close) => (
                <>
                  <div className="border-b border-slate-100 px-3 py-2">
                    <p className="truncate text-sm font-medium text-slate-900">{user?.name}</p>
                    <p className="truncate text-xs text-slate-500">{user?.email}</p>
                    <p className="truncate text-xs text-slate-500">{user?.profile.name} · {user?.role.name}</p>
                  </div>
                  <button type="button" role="menuitem" onClick={() => { close(); void logout(); }}
                    className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
                    <LogOut className="size-4 text-slate-400" aria-hidden /> Sign out
                  </button>
                </>
              )}
            </Menu>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
