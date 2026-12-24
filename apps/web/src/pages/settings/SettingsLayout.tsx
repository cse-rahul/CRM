import { BadgeCheck, Building, Building2, FileText, GitBranch, GitMerge, Hash, KeyRound, ListChecks, MousePointerClick, SlidersHorizontal, Users, Warehouse } from 'lucide-react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

export const SETTINGS_NAV = [
  {
    group: 'Organisation',
    items: [
      { to: '/settings/organisation', label: 'Name and logo', icon: Building2, permission: 'settings.manage' },
      { to: '/settings/subscription', label: 'Subscription', icon: BadgeCheck, permission: 'users.manage' },
      { to: '/settings/users', label: 'Users and licences', icon: Users, permission: 'users.manage' },
    ],
  },
  {
    group: 'Customization',
    items: [
      { to: '/settings/modules', label: 'Modules and fields', icon: SlidersHorizontal, permission: 'settings.manage' },
      { to: '/settings/field-rules', label: 'Field rules', icon: ListChecks, permission: 'settings.manage' },
      { to: '/settings/buttons', label: 'Buttons', icon: MousePointerClick, permission: 'settings.manage' },
      { to: '/settings/print-templates', label: 'Print templates', icon: FileText, permission: 'settings.manage' },
      { to: '/settings/record-ids', label: 'Record IDs', icon: Hash, permission: 'settings.manage' },
      { to: '/settings/conversion-mapping', label: 'Conversion mapping', icon: GitMerge, permission: 'settings.manage' },
      { to: '/settings/pipelines', label: 'Pipelines and stages', icon: GitBranch, permission: 'settings.manage' },
    ],
  },
  {
    group: 'Setup',
    items: [
      { to: '/settings/entities', label: 'Company GSTINs', icon: Building, permission: 'settings.manage' },
      { to: '/settings/warehouses', label: 'Warehouses', icon: Warehouse, permission: 'settings.manage' },
      { to: '/settings/profiles', label: 'Profiles and roles', icon: KeyRound, permission: 'profiles.manage' },
    ],
  },
];

/** Settings: customisation and setup live here, away from the day-to-day modules. */
export function SettingsLayout() {
  const { hasSystem } = useAuth();
  const location = useLocation();
  const groups = SETTINGS_NAV.map((g) => ({ ...g, items: g.items.filter((i) => hasSystem(i.permission)) })).filter((g) => g.items.length);
  const first = groups[0]?.items[0];
  if (location.pathname.replace(/\/$/, '') === '/settings' && first) return <Navigate to={first.to} replace />;

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Small screens: the settings pages as one scrolling row of pills. */}
      <nav aria-label="Settings pages" className="scrollbar-none flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200/80 bg-white px-3 py-2 md:hidden">
        {groups.flatMap((g) => g.items).map((i) => (
          <NavLink key={i.to} to={i.to} className={({ isActive }) => cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] whitespace-nowrap transition-colors',
            isActive ? 'bg-brand-50 font-medium text-brand-700 ring-1 ring-brand-200' : 'text-slate-600 hover:bg-slate-50',
          )}>
            <i.icon className="size-3.5" aria-hidden /> {i.label}
          </NavLink>
        ))}
      </nav>
      <aside className="scrollbar-thin hidden w-60 shrink-0 overflow-y-auto border-r border-slate-200/80 bg-white px-3 py-5 md:block">
        <h1 className="mb-5 px-3 text-base font-semibold tracking-tight text-slate-900">Settings</h1>
        <nav aria-label="Settings" className="space-y-5">
          {groups.map((g) => (
            <div key={g.group}>
              <p className="mb-1 px-3 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">{g.group}</p>
              {g.items.map((i) => (
                <NavLink key={i.to} to={i.to} className={({ isActive }) => cn(
                  'flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] transition-colors',
                  isActive ? 'bg-brand-50 font-medium text-brand-700' : 'text-slate-700 hover:bg-slate-50',
                )}>
                  <i.icon className="size-4" aria-hidden /> {i.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
        <Outlet />
      </div>
    </div>
  );
}
