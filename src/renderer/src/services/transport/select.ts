import type { KodaTarget } from '../target';
import type { TransportKind } from './types';

/**
 * Transport selection (L30 §5.1): the build target fixes what is possible; a URL parameter only
 * chooses among the allowed options on the web target. `desktop` is always `ipc` (it ignores
 * `?core`, and never falls back to the mock); `web` is `mock` unless `?core=attach` (any other
 * `core` value, such as `ws://x`, keeps `mock`); `pwa` is always `ws`.
 */
export function selectTransport(target: KodaTarget, params: URLSearchParams): TransportKind {
  switch (target) {
    case 'desktop':
      return 'ipc';
    case 'pwa':
      return 'ws';
    case 'web':
      return params.get('core') === 'attach' ? 'ws' : 'mock';
  }
}
