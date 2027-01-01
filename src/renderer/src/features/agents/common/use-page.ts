import { usePagedQuery, type InputOf, type QueryPath } from '@/services';
export function usePage<P extends QueryPath>(path: P, input: InputOf<P>) {
  const page = usePagedQuery(path, input);
  return {
    ...page,
    failed: !!page.error || page.status === 'error' || page.status === 'unavailable',
  };
}
