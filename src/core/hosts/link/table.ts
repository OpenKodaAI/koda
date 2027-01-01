/** The state of the link with the Core of one host (L24b §4.4). No socket and no clock are here. */
export const CORE_LINK_STATES = [
  'absent',
  'probing',
  'starting',
  'handshaking',
  'linked',
  'busy',
  'frozen',
  'core_down',
] as const;
export type CoreLinkState = (typeof CORE_LINK_STATES)[number];

export const CORE_LINK_EVENTS = [
  'ssh-online',
  'timer',
  'answers',
  'nobody',
  'started',
  'start-failed',
  'gave-up',
  'hello',
  'other-version',
  'rival',
  'lost',
  'ssh-lost',
  'user',
] as const;
export type CoreLinkEvent = (typeof CORE_LINK_EVENTS)[number];

type Row = Partial<Record<CoreLinkEvent, CoreLinkState>>;
const always: Row = { 'ssh-lost': 'absent' };

/** What is not here changes nothing. */
export const CORE_LINK_TABLE: Readonly<Record<CoreLinkState, Row>> = {
  absent: { 'ssh-online': 'probing', timer: 'probing', user: 'probing' },
  probing: { ...always, answers: 'handshaking', nobody: 'starting', lost: 'absent' },
  starting: {
    ...always,
    started: 'probing',
    'start-failed': 'absent',
    'gave-up': 'core_down',
    lost: 'absent',
  },
  handshaking: {
    ...always,
    hello: 'linked',
    'other-version': 'frozen',
    rival: 'busy',
    lost: 'absent',
  },
  linked: { ...always, lost: 'absent' },
  busy: { ...always, timer: 'probing', user: 'probing' },
  frozen: { ...always, lost: 'absent', user: 'probing' },
  core_down: { ...always, user: 'probing' },
};

export const nextCoreLink = (
  state: CoreLinkState,
  event: CoreLinkEvent,
): CoreLinkState | undefined => CORE_LINK_TABLE[state][event];

/** Three starts that fail within ten minutes, and nobody tries again without a person. */
export const START_ATTEMPTS = 3;
export const START_WINDOW_MS = 600_000;

/** Whether this failure is the one that ends the attempts. `failed` holds the times of the others. */
export function givesUp(failed: number[], at: number): boolean {
  failed.push(at);
  while (failed[0] !== undefined && failed[0] <= at - START_WINDOW_MS) failed.shift();
  return failed.length >= START_ATTEMPTS;
}
