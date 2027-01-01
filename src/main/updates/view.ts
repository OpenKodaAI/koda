import { KodaError } from '@koda/contracts/errors';
import type { UpdateState } from '@koda/contracts/views/release';
import type { UpdatableBuild } from './build';
import type { Phase } from './machine';
import type { UpdateMemory } from './memory';
import { releasePage } from './names';

/** What the screens show of a phase. The addresses are Koda's own (L29 §7). */
export function viewOf(
  phase: Phase,
  context: {
    build: UpdatableBuild | undefined;
    page: string;
    appVersion: string;
    memory: UpdateMemory;
    stale: boolean;
  },
): UpdateState {
  const { build, page, memory } = context;
  if (!build || phase.at === 'off') return { state: 'off', reason: 'dev-build' };
  const left = memory.rolledBackFrom;
  const notes = {
    mode: build.mode,
    ...(context.stale ? { stale: true } : {}),
    ...(left && left !== context.appVersion ? { rolledBack: left } : {}),
  };
  switch (phase.at) {
    case 'idle':
    case 'checking':
      return { ...notes, state: phase.at };
    case 'up-to-date':
      return { ...notes, state: phase.at, checkedAt: new Date(phase.checkedAt).toISOString() };
    case 'available': {
      const { version, file } = phase.offer;
      const url = releasePage(page, version);
      // A person downloads another file than the one of the feed: a `dmg`, or a `deb`.
      const size = build.mode === 'install' ? { sizeBytes: file.size } : {};
      return { ...notes, state: 'available', version, notesUrl: url, pageUrl: url, ...size };
    }
    case 'downloading': {
      const { pct, offer } = phase;
      return { ...notes, mode: 'install', state: 'downloading', version: offer.version, pct };
    }
    case 'ready':
      return { ...notes, mode: 'install', state: 'ready', version: phase.offer.version };
    case 'error':
      return { ...notes, state: 'error', error: new KodaError(phase.code).toJSON() };
  }
}
