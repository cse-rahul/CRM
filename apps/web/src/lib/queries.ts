import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { CustomField } from './types';

/** Active custom fields of a module, as this user may see them. */
export function useCustomFields(module: string) {
  return useQuery({
    queryKey: ['custom-fields', module],
    queryFn: ({ signal }) => api<CustomField[]>('/custom-fields', { query: { module }, signal }),
    staleTime: 5 * 60_000,
  });
}
