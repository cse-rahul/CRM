import { Building2, LogOut, Search, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { GlobalSearch } from '@/components/GlobalSearch';
import { Button } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

function NavItem({ to, icon: Icon, children }: { to: string; icon: typeof Building2; children: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
          isActive ? 'bg-white/10 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white',
        )
      }
    >
      <Icon className="size-4" aria-hidden />
      {children}
    </NavLink>
  );
}

export function AppShell() {
  const { user, logout, can, hasSystem } = useAuth();
  const [searchOpen, setSearchOpen] = useState(false);
  const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col bg-slate-900 px-3 py-4">
        <div className="mb-6 flex items-center gap-2 px-3">
          <div className="grid size-7 place-items-center rounded-md bg-brand-500 text-sm font-bold text-white">C</div>
          <span className="font-semibold text-white">CRM</span>
        </div>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1">
          {can('ACCOUNT', 'view') && <NavItem to="/accounts" icon={Building2}>Accounts</NavItem>}
          {hasSystem('settings.manage') && (
            <>
              <p className="mt-6 mb-1 px-3 text-xs font-semibold tracking-wide text-slate-500 uppercase">Settings</p>
              <NavItem to="/settings/custom-fields" icon={SlidersHorizontal}>Custom fields</NavItem>
            </>
          )}
        </nav>
        <div className="border-t border-white/10 px-3 pt-3">
          <p className="truncate text-sm font-medium text-white">{user?.name}</p>
          <p className="truncate text-xs text-slate-400">{user?.profile.name}</p>
          <Button variant="ghost" size="sm" onClick={() => void logout()} className="mt-2 -ml-3 text-slate-300 hover:bg-white/5 hover:text-white">
            <LogOut className="size-4" aria-hidden /> Sign out
          </Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center border-b border-slate-200 bg-white px-6">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex h-9 w-full max-w-md cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 text-sm text-slate-500 hover:bg-slate-100"
          >
            <Search className="size-4" aria-hidden />
            <span className="flex-1 text-left">Search…</span>
            <kbd className="rounded border border-slate-200 bg-white px-1.5 text-[10px]">{isMac ? '⌘' : 'Ctrl'} K</kbd>
          </button>
        </header>
        <main className="flex-1 overflow-y-auto px-6 py-6">
          <Outlet />
        </main>
      </div>
      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
