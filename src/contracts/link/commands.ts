import type { LinkPath } from './meta';

/**
 * What a person can do to a session of a host, and the call that does it there (L24b §5.24). A Core
 * of an older contract has no such call: the action is refused then, and nothing is sent.
 */
export const hostCommands = {
  send: { path: 'hostlink.runs.start', since: '0.11.0' },
  stop: { path: 'hostlink.runs.control', since: '0.11.0' },
  steer: { path: 'hostlink.runs.control', since: '0.11.0' },
  pause: { path: 'hostlink.runs.control', since: '0.11.0' },
  resume: { path: 'hostlink.runs.control', since: '0.11.0' },
  promote: { path: 'hostlink.runs.control', since: '0.11.0' },
  rewind: { path: 'hostlink.sessions.rewind', since: '0.11.0' },
  delete: { path: 'hostlink.messages.delete', since: '0.11.0' },
  react: { path: 'hostlink.messages.react', since: '0.11.0' },
  continue: { path: 'hostlink.queue.continue', since: '0.11.0' },
  retry: { path: 'hostlink.approvals.retry', since: '0.11.0' },
  continueWithout: { path: 'hostlink.approvals.continueWithout', since: '0.11.0' },
} as const satisfies Record<string, { path: LinkPath; since: string }>;
export type HostCommand = keyof typeof hostCommands;
