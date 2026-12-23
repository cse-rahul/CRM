import { useMutation } from '@tanstack/react-query';
import {
  Boxes, Building2, CalendarDays, CalendarRange, Phone, ChevronDown, CircleCheckBig, ClipboardList, Crown, FileText, Handshake, LayoutDashboard, LogOut, MailWarning, Menu as MenuIcon, Package,
  PanelLeftClose, PanelLeftOpen, Plus, Receipt, ScanBarcode, Search, Settings, ShoppingCart, Target, Truck, UserRound,
  ChartColumn, Lock, Warehouse, X, type LucideIcon,
  ShieldCheck, Trophy, MapPin, MapPinned, Bike,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { GlobalSearch } from '@/components/GlobalSearch';
import { NotificationBell } from '@/components/NotificationBell';
import { useToast } from '@/components/Toast';
import { Avatar, Button, Kbd, Menu, MenuItem } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { APP_NAME } from '@/lib/brand';
import { useModules } from '@/lib/meta';
import { cn } from '@/lib/utils';

export const MODULE_ICONS: Record<string, LucideIcon> = {
  LEAD: Target, CONTACT: UserRound, ACCOUNT: Building2, DEAL: Handshake, PRODUCT: Package,
  QUOTE: FileText, SALES_ORDER: ClipboardList, INVOICE: Receipt,
  VENDOR: Truck, PURCHASE_ORDER: ShoppingCart, ASSET: ScanBarcode, INVENTORY: Warehouse,
  TASK: CircleCheckBig, MEETING: CalendarDays, CALL: Phone,
};

/** Sidebar sections. `page` entries are app pages that are not record modules. */
type NavEntry = { module: string } | { page: string; label: string; icon: LucideIcon; to: string; requires?: string | string[] };
const GROUPS: { label: string; items: NavEntry[] }[] = [
  {
    label: 'Sales',
    items: [
      { module: 'LEAD' }, { module: 'CONTACT' }, { module: 'ACCOUNT' }, { module: 'DEAL' },
      { page: 'targets', label: 'Sales targets', icon: Trophy, to: '/targets' },
    ],
  },
  {
    label: 'Activities',
    items: [
      { page: 'calendar', label: 'Calendar', icon: CalendarRange, to: '/calendar', requires: ['TASK', 'MEETING', 'CALL'] },
      { module: 'TASK' }, { module: 'MEETING' }, { module: 'CALL' },
      { page: 'field-day', label: 'My day', icon: MapPin, to: '/field', requires: 'MEETING' },
      { page: 'field-report', label: 'Field visits', icon: MapPinned, to: '/reports/field-visits', requires: 'MEETING' },
      { page: 'conveyance', label: 'Conveyance', icon: Bike, to: '/conveyance', requires: 'MEETING' },
    ],
  },
  {
    label: 'Billing',
    items: [
      { module: 'QUOTE' }, { module: 'SALES_ORDER' }, { module: 'INVOICE' },
      { page: 'coverage-report', label: 'Warranty & renewals', icon: ShieldCheck, to: '/reports/coverage', requires: 'INVOICE' },
    ],
  },
  {
    label: 'Inventory',
    items: [
      { module: 'PRODUCT' },
      { page: 'inventory', label: 'Stock', icon: Boxes, to: '/inventory', requires: 'INVENTORY' },
      { module: 'PURCHASE_ORDER' }, { module: 'VENDOR' },
      { page: 'vendor-report', label: 'Vendor performance', icon: ChartColumn, to: '/reports/vendors', requires: ['PURCHASE_ORDER', 'INVOICE'] },
      { module: 'ASSET' },
    ],
  },
];

const SETTINGS_PERMISSIONS = ['settings.manage', 'users.manage', 'profiles.manage'];

function navClass(collapsed: boolean) {
  return ({ isActive }: { isActive: boolean }) => cn(
    'group relative flex items-center gap-3 rounded-lg px-2.5 py-[7px] text-[13px] font-medium transition-colors',
    collapsed && 'justify-center px-0',
    isActive ? 'bg-white/10 text-white' : 'text-slate-400 hover:bg-white/5 hover:text-slate-100',
  );
}

function NavItem({ to, icon: Icon, label, collapsed, end }: { to: string; icon: LucideIcon; label: string; collapsed: boolean; end?: boolean }) {
  return (
    <NavLink to={to} end={end} title={collapsed ? label : undefined} className={navClass(collapsed)}>
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r bg-brand-400" aria-hidden />}
          <Icon className={cn('size-[18px] shrink-0', isActive ? 'text-brand-300' : 'text-slate-500 group-hover:text-slate-300')} aria-hidden />
          {!collapsed && <span className="truncate">{label}</span>}
        </>
      )}
    </NavLink>
  );
}

/** The organisation's logo, or its first letter when it has none. */
export function OrgMark({ name, logoUrl, className }: { name: string; logoUrl?: string | null; className?: string }) {
  return logoUrl ? (
    <img src={logoUrl} alt="" className={cn('size-8 shrink-0 rounded-md bg-white object-contain p-0.5', className)} />
  ) : (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-md bg-ink-700 text-xs font-semibold text-slate-200', className)} aria-hidden>
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

/** The global Create menu: everyday records, grouped. */
const QUICK_CREATE = [
  { label: 'Sales', modules: ['LEAD', 'CONTACT', 'ACCOUNT', 'DEAL'] },
  { label: 'Activities', modules: ['TASK', 'MEETING', 'CALL'] },
  { label: 'Billing', modules: ['QUOTE', 'SALES_ORDER', 'INVOICE'] },
  { label: 'Inventory', modules: ['PRODUCT', 'PURCHASE_ORDER', 'VENDOR'] },
];

/** Trial days left, or a paid plan close to its renewal date; links admins to the subscription page. */
function TrialBadge() {
  const { user, hasSystem } = useAuth();
  const t = user?.tenant;
  if (!t) return null;
  const trial = t.plan === 'TRIAL';
  const end = trial ? t.trialEndsAt : t.subscriptionEndsAt;
  if (!end) return null;
  const days = Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 86_400_000));
  if (!trial && days > 15) return null;
  const text = t.subscriptionExpired ? (trial ? 'Trial ended' : 'Subscription ended') : trial
    ? (days === 0 ? 'Trial ends today' : `${days} day${days === 1 ? '' : 's'} left in trial`)
    : (days === 0 ? 'Subscription ends today' : `Renews in ${days} day${days === 1 ? '' : 's'}`);
  const cls = cn('hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset sm:inline-flex',
    days <= 3 ? 'bg-amber-50 text-amber-800 ring-amber-200' : 'bg-brand-50 text-brand-700 ring-brand-200/70');
  const body = <><Crown className="size-3.5" aria-hidden />{text}</>;
  return hasSystem('users.manage')
    ? <Link to="/settings/subscription" className={cn(cls, 'hover:brightness-95')}>{body}</Link>
    : <span className={cls}>{body}</span>;
}

/** After a trial or subscription ends the organisation is read-only until Nimit360 extends it: the API refuses changes. */
function ExpiredBanner() {
  const { user, hasSystem } = useAuth();
  const t = user?.tenant;
  if (!t?.subscriptionExpired) return null;
  const what = t.plan === 'TRIAL' ? 'free trial' : 'subscription';
  return (
    <div role="status" className="flex items-center gap-3 border-b border-rose-200 bg-rose-50 px-5 py-2 text-sm text-rose-900">
      <Lock className="size-4 shrink-0" aria-hidden />
      <p className="flex-1">Your {what} has ended, so this organisation is read-only: you can view and export your data, but not add or change records. Contact Nimit360 to continue.</p>
      {hasSystem('users.manage') && <Link to="/settings/subscription" className="shrink-0 font-medium underline underline-offset-2 hover:text-rose-950">View subscription</Link>}
    </div>
  );
}

function VerifyBanner() {
  const { user } = useAuth();
  const toast = useToast();
  const [hidden, setHidden] = useState(false);
  const resend = useMutation({
    mutationFn: () => api('/auth/verify-email/resend', { method: 'POST' }),
    onSuccess: () => toast(`We sent a new link to ${user?.email}`),
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not send the email', 'error'),
  });
  if (hidden || !user || user.emailVerified !== false || user.actorType !== 'USER') return null;
  return (
    <div className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm text-amber-900">
      <MailWarning className="size-4 shrink-0" aria-hidden />
      <p className="flex-1">Confirm your email address ({user.email}) to keep your account secure.</p>
      <Button size="xs" variant="outline" loading={resend.isPending} onClick={() => resend.mutate()}>Resend email</Button>
      <button type="button" aria-label="Dismiss" onClick={() => setHidden(true)} className="cursor-pointer rounded p-1 hover:bg-amber-100"><X className="size-4" /></button>
    </div>
  );
}

/** The sidebar's logo, organisation, navigation and footer: in the desktop rail and the mobile drawer. */
function SidebarBody({ collapsed, onToggle }: { collapsed: boolean; onToggle?: () => void }) {
  const { user, can, hasSystem } = useAuth();
  const modules = useModules();
  const byModule = new Map((modules.data ?? []).map((m) => [m.module, m]));
  const showSettings = SETTINGS_PERMISSIONS.some((p) => hasSystem(p));
  return (
    <>
      <div className={cn('flex h-14 items-center gap-2.5 px-4', collapsed && 'justify-center px-0')}>
        <Link to="/" className="flex min-w-0 items-center gap-2.5" aria-label={`${APP_NAME} home`}>
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-brand-400 to-brand-700 shadow-lg shadow-brand-900/40">
            <svg viewBox="0 0 24 24" className="size-4.5 text-white" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 17 9.5 11.5l3.5 3.5L20 8" /><path d="M15 8h5v5" />
            </svg>
          </span>
          {!collapsed && <span className="truncate font-semibold tracking-tight text-white">{APP_NAME}</span>}
        </Link>
      </div>

      {!collapsed && user?.tenant && (
        <div className="mx-3 mb-2 flex items-center gap-2.5 rounded-lg bg-white/5 px-2.5 py-2 ring-1 ring-white/5">
          <OrgMark name={user.tenant.name} logoUrl={user.tenant.logoUrl} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-slate-100">{user.tenant.name}</p>
            <p className="truncate text-[11px] text-slate-500">{user.tenant.plan === 'TRIAL' ? 'Free trial' : user.tenant.plan.toLowerCase()}</p>
          </div>
        </div>
      )}

      <nav aria-label="Main" className="scrollbar-thin flex-1 space-y-5 overflow-y-auto px-3 py-2">
        <div className="space-y-0.5">
          <NavItem to="/" end icon={LayoutDashboard} label="Dashboard" collapsed={collapsed} />
        </div>
        {GROUPS.map((g) => {
          const items = g.items.flatMap((it) => {
            if ('module' in it) {
              const m = byModule.get(it.module);
              return m ? [{ key: m.module, to: `/${m.path}`, label: m.plural, icon: MODULE_ICONS[m.module] ?? FileText }] : [];
            }
            const ok = !it.requires || [it.requires].flat().some((m) => can(m, 'view'));
            return ok ? [{ key: it.page, to: it.to, label: it.label, icon: it.icon }] : [];
          });
          if (!items.length) return null;
          return (
            <div key={g.label}>
              {collapsed ? <div className="mx-auto mb-2 h-px w-6 bg-white/10" /> : (
                <p className="mb-1.5 px-2.5 text-[10.5px] font-semibold tracking-[0.08em] text-slate-500 uppercase">{g.label}</p>
              )}
              <div className="space-y-0.5">
                {items.map((i) => <NavItem key={i.key} to={i.to} icon={i.icon} label={i.label} collapsed={collapsed} />)}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="space-y-0.5 border-t border-white/5 px-3 py-3">
        {showSettings && <NavItem to="/settings" icon={Settings} label="Settings" collapsed={collapsed} />}
        {onToggle && <button type="button" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={cn('flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-[7px] text-[13px] font-medium text-slate-500 hover:bg-white/5 hover:text-slate-200', collapsed && 'justify-center px-0')}>
          {collapsed ? <PanelLeftOpen className="size-[18px]" /> : <><PanelLeftClose className="size-[18px]" /> Collapse</>}
        </button>}
      </div>
    </>
  );
}

export function AppShell() {
  const { user, logout, can, hasSystem } = useAuth();
  const modules = useModules();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('crm.sidebar') === 'collapsed');
  const [drawer, setDrawer] = useState(false);
  // The drawer closes on navigation and with Escape.
  useEffect(() => setDrawer(false), [location.pathname]);
  useEffect(() => {
    if (!drawer) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [drawer]);
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  const showSettings = SETTINGS_PERMISSIONS.some((p) => hasSystem(p));

  const toggle = () => {
    setCollapsed((c) => {
      localStorage.setItem('crm.sidebar', c ? 'expanded' : 'collapsed');
      return !c;
    });
  };

  // Quick create: everyday records only, grouped. Serial numbers are left out: they enter stock on a goods receipt.
  const creatableGroups = QUICK_CREATE
    .map((g) => ({ label: g.label, items: g.modules.map((id) => (modules.data ?? []).find((m) => m.module === id)).filter((m): m is NonNullable<typeof m> => !!m && can(m.module, 'create')) }))
    .filter((g) => g.items.length);
  const creatable = creatableGroups.flatMap((g) => g.items);

  return (
    <div className="flex h-full">
      <aside className={cn('hidden shrink-0 flex-col bg-ink-950 transition-[width] duration-200 lg:flex', collapsed ? 'w-[68px]' : 'w-64')}>
        <SidebarBody collapsed={collapsed} onToggle={toggle} />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 animate-fade-in bg-ink-950/50" onClick={() => setDrawer(false)} aria-hidden />
          <aside className="relative flex h-full w-72 max-w-[85vw] animate-fade-in flex-col bg-ink-950 shadow-2xl">
            <button type="button" onClick={() => setDrawer(false)} aria-label="Close menu"
              className="absolute top-3.5 right-3 z-10 cursor-pointer rounded-md p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"><X className="size-5" /></button>
            <SidebarBody collapsed={false} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Its own layer, above the page, so its menus are never covered by the page's sticky or positioned parts. */}
        <header className="relative z-30 flex h-14 shrink-0 items-center gap-2 border-b border-slate-200/80 bg-white/80 px-3 backdrop-blur sm:gap-3 sm:px-5">
          <button type="button" onClick={() => setDrawer(true)} aria-label="Open menu"
            className="cursor-pointer rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden"><MenuIcon className="size-5" /></button>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Search"
            className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-3 text-sm text-slate-400 transition-colors hover:border-slate-300 hover:bg-white sm:max-w-md"
          >
            <Search className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">Search leads, accounts, invoices…</span>
            <span className="hidden sm:inline-flex"><Kbd>{isMac ? '⌘' : 'Ctrl'} K</Kbd></span>
          </button>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <TrialBadge />
            <NotificationBell />
            {creatable.length > 0 && (
              <Menu
                className="max-h-[70vh] w-60 overflow-y-auto"
                button={(t, open) => (
                  <Button size="sm" onClick={t} aria-expanded={open} aria-label="Create">
                    <Plus className="size-4" /> <span className="hidden sm:inline">Create</span> <ChevronDown className="hidden size-3.5 opacity-70 sm:block" />
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    {creatableGroups.map((g) => (
                      <div key={g.label}>
                        <p className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">{g.label}</p>
                        {g.items.map((m) => {
                          const Icon = MODULE_ICONS[m.module] ?? FileText;
                          return <MenuItem key={m.module} icon={<Icon />} onClick={() => { close(); navigate(`/${m.path}/new`); }}>{m.label}</MenuItem>;
                        })}
                      </div>
                    ))}
                  </>
                )}
              </Menu>
            )}
            <Menu
              button={(t, open) => (
                <button type="button" onClick={t} aria-label="Account menu" aria-expanded={open} className="ml-1 cursor-pointer rounded-full ring-offset-2 hover:ring-2 hover:ring-brand-200">
                  <Avatar name={user?.name} size="sm" />
                </button>
              )}
            >
              {(close) => (
                <>
                  <div className="flex items-center gap-3 px-2.5 py-2.5">
                    <Avatar name={user?.name} />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{user?.name}</p>
                      <p className="truncate text-xs text-slate-500">{user?.email}</p>
                    </div>
                  </div>
                  <div className="mx-2.5 mb-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                    {user?.profile.name} · {user?.role.name}
                  </div>
                  <div className="my-1 h-px bg-slate-100" />
                  {showSettings && <MenuItem icon={<Settings />} onClick={() => { close(); navigate('/settings'); }}>Settings</MenuItem>}
                  <MenuItem icon={<LogOut />} onClick={() => { close(); void logout(); }}>Sign out</MenuItem>
                </>
              )}
            </Menu>
          </div>
        </header>
        <ExpiredBanner />
        <VerifyBanner />
        {/* isolate: whatever the page stacks stays below the header and its menus. */}
        <main key={location.pathname.split('/')[1]} className="isolate min-h-0 flex-1 animate-fade-in overflow-y-auto">
          <Outlet />
        </main>
      </div>
      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
