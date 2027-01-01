import { useMemo } from 'react';
import type { User } from '@/domain';
import { useQuery } from './data/hooks';
import { readQuery } from './data/read';
import type { Resource } from './use-resource';

/** The local profile (`profile.get`, L26 §3): replaces the legacy `services.session.user`. */
export function useProfile(): Resource<User> {
  const { status, data, error } = useQuery('profile.get', {});
  return useMemo<Resource<User>>(() => {
    if (status === 'ready' && data) return { status: 'ready', data, error: undefined };
    if (status === 'loading') return { status: 'loading', data: undefined, error: undefined };
    return { status: 'error', data: undefined, error: error ?? new Error(status) };
  }, [status, data, error]);
}

export function loadProfile(): Promise<User> {
  return readQuery('profile.get', {});
}
