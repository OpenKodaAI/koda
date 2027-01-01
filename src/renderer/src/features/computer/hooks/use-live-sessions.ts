import { useMemo } from 'react';
import { useQuery, type ComputerSession } from '@/services';

const NONE: ComputerSession[] = [];

/** The sessions of computer use that did not end (L23 §3.1), on every host. */
export function useLiveSessions(enabled = true): ComputerSession[] {
  return useQuery('computer.status', {}, { enabled }).data?.live ?? NONE;
}

export function useLiveSession(id: string): ComputerSession | undefined {
  const live = useLiveSessions();
  return useMemo(() => live.find((session) => session.id === id), [live, id]);
}

/** The question before a session comes before its driver, so it takes every way to answer. */
export const isStarting = ({ state, actionCount }: ComputerSession) =>
  state === 'awaiting_approval' && actionCount === 0;

/** The session whose agent moves the pointer of this computer, if there is one. */
export function useScreenControl(enabled = true): ComputerSession | undefined {
  const live = useLiveSessions(enabled);
  return live.find(
    (session) => session.kind === 'desktop' && session.hostId === undefined && !isStarting(session),
  );
}
