import { describe, expect, it } from 'vitest';
import { HOST_CORE_STATES } from '@koda/contracts/views/hosts';
import { CORE_EVENTS, nextCoreState } from './state';

describe('the state of the Core on a host', () => {
  it('L24b §4.3: every pair of state and event', () => {
    const table = Object.fromEntries(
      HOST_CORE_STATES.map((state) => [
        state,
        CORE_EVENTS.flatMap((event) => {
          const next = nextCoreState(state, event);
          return next ? [`${event} → ${next}`] : [];
        }),
      ]),
    );
    const found = [
      'differs → update_pending',
      'incompatible → incompatible',
      'update → installing',
      'newer → newer_on_host',
      'same → installed',
    ];
    expect(table).toEqual({
      none: ['install → installing'],
      installing: [
        'done → installed',
        'failed → install_failed',
        'cut → none',
        'kept → installed',
        'differs → update_pending',
        'incompatible → incompatible',
        'newer → newer_on_host',
      ],
      install_failed: ['install → installing'],
      installed: found,
      update_pending: ['kept → installed', ...found],
      incompatible: ['kept → installed', ...found],
      newer_on_host: ['kept → installed', ...found],
    });
  });
});
