import { describe, expect, it } from 'vitest';
import { CORE_LINK_EVENTS, CORE_LINK_STATES, givesUp, nextCoreLink } from './table';

describe('the state of the link with a host Core', () => {
  it('L24b §4.4: every pair of state and event', () => {
    const table = Object.fromEntries(
      CORE_LINK_STATES.map((state) => [
        state,
        CORE_LINK_EVENTS.flatMap((event) => {
          const next = nextCoreLink(state, event);
          return next ? [`${event} → ${next}`] : [];
        }),
      ]),
    );
    expect(table).toEqual({
      absent: ['ssh-online → probing', 'timer → probing', 'user → probing'],
      probing: ['answers → handshaking', 'nobody → starting', 'lost → absent', 'ssh-lost → absent'],
      starting: [
        'started → probing',
        'start-failed → absent',
        'gave-up → core_down',
        'lost → absent',
        'ssh-lost → absent',
      ],
      handshaking: [
        'hello → linked',
        'other-version → frozen',
        'rival → busy',
        'lost → absent',
        'ssh-lost → absent',
      ],
      linked: ['lost → absent', 'ssh-lost → absent'],
      busy: ['timer → probing', 'ssh-lost → absent', 'user → probing'],
      frozen: ['lost → absent', 'ssh-lost → absent', 'user → probing'],
      core_down: ['ssh-lost → absent', 'user → probing'],
    });
  });

  it('L24b §4.4: three failed starts in ten minutes are enough', () => {
    const failed: number[] = [];
    expect(givesUp(failed, 0)).toBe(false);
    expect(givesUp(failed, 300_000)).toBe(false);
    // The first one is ten minutes old, so it does not count any more.
    expect(givesUp(failed, 600_000)).toBe(false);
    expect(givesUp(failed, 700_000)).toBe(true);
  });
});
