import { ChevronRight, SlidersHorizontal } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ErrorAlert, PageHeader, Spinner } from '@/components/ui';
import { useModules } from '@/lib/meta';

const GROUPS: { name: string; modules: string[] }[] = [
  { name: 'Sales', modules: ['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL'] },
  { name: 'Catalogue', modules: ['PRODUCT'] },
  { name: 'Sales documents', modules: ['QUOTE', 'SALES_ORDER', 'INVOICE'] },
  { name: 'Purchasing and stock', modules: ['VENDOR', 'PURCHASE_ORDER', 'ASSET'] },
  { name: 'Activities', modules: ['TASK', 'MEETING', 'CALL'] },
];

/** Settings → Modules and fields: pick a module to open its layout builder. */
export function ModulesPage() {
  const modules = useModules();
  const all = modules.data ?? [];
  const known = new Set(GROUPS.flatMap((g) => g.modules));
  const groups = [...GROUPS, { name: 'Other', modules: all.map((m) => m.module).filter((m) => !known.has(m)) }]
    .map((g) => ({ ...g, items: g.modules.map((m) => all.find((x) => x.module === m)).filter((x) => !!x) }))
    .filter((g) => g.items.length);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Modules and fields"
        icon={<SlidersHorizontal />}
        description="Choose a module to customise it: add and delete fields, arrange sections, rename fields, and mark them required or unique. System fields the app relies on stay in place."
      />
      <ErrorAlert error={modules.error} className="mb-4" />
      {modules.isPending ? <div className="p-8 text-center"><Spinner label="Loading modules" /></div> : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.name} aria-label={g.name}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{g.name}</h2>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {g.items.map((m) => (
                  <li key={m.module}>
                    <Link to={`/settings/modules/${m.module}`}
                      className="group flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 hover:border-brand-300 hover:shadow-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-slate-900">{m.plural}</p>
                        <p className="text-xs text-slate-500">Fields and layout</p>
                      </div>
                      <ChevronRight className="size-4 text-slate-400 group-hover:text-brand-600" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
