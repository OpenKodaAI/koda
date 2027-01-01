import { useEffect, useState, type DependencyList } from 'react';

export type Resource<T> =
  | { status: 'loading'; data: undefined; error: undefined }
  | { status: 'ready'; data: T; error: undefined }
  | { status: 'error'; data: undefined; error: Error };

const loading = { status: 'loading', data: undefined, error: undefined } as const;

/**
 * Loads data from a service call and tracks its state.
 *
 *   const agents = useResource(() => services.agents.list(), []);
 *   if (agents.status !== 'ready') return <Skeleton />;
 *
 * Re-runs when `deps` change, keeping the previous data visible until the new data arrives;
 * a stale response never overwrites a newer one.
 */
export function useResource<T>(load: () => Promise<T>, deps: DependencyList): Resource<T> {
  const [state, setState] = useState<Resource<T>>(loading);

  useEffect(() => {
    let current = true;
    load().then(
      (data) => current && setState({ status: 'ready', data, error: undefined }),
      (error: unknown) =>
        current &&
        setState({
          status: 'error',
          data: undefined,
          error: error instanceof Error ? error : new Error(String(error)),
        }),
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- callers own the dependency list
  }, deps);

  return state;
}
