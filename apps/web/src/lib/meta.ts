import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { IssuingEntityOption, ModuleMeta, ModuleSummary, Pipeline } from './types';

/** Modules the user can open, in sidebar order. */
export function useModules() {
  return useQuery({
    queryKey: ['meta', 'modules'],
    queryFn: ({ signal }) => api<ModuleSummary[]>('/meta/modules', { signal }),
    staleTime: 10 * 60_000,
  });
}

/** The module behind a URL segment ('leads' → LEAD), or null while loading / when unknown. */
export function useModuleByPath(path: string | undefined) {
  const modules = useModules();
  return { ...modules, data: modules.data?.find((m) => m.path === path) ?? null, known: modules.data };
}

/** Fields, sections, permissions and features of a module, as this user may see them. */
export function useModuleMeta(module: string | undefined) {
  return useQuery({
    queryKey: ['meta', 'module', module],
    queryFn: ({ signal }) => api<ModuleMeta>(`/meta/modules/${module}`, { signal }),
    enabled: !!module,
    staleTime: 5 * 60_000,
  });
}

export function usePipelines(enabled = true) {
  return useQuery({
    queryKey: ['pipelines'],
    queryFn: ({ signal }) => api<Pipeline[]>('/pipelines', { signal }),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useMyEntities(enabled = true) {
  return useQuery({
    queryKey: ['issuing-entities', 'mine'],
    queryFn: ({ signal }) => api<IssuingEntityOption[]>('/issuing-entities/mine', { signal }),
    enabled,
    staleTime: 5 * 60_000,
  });
}
