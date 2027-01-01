import type { Migration } from './types';

/**
 * A person with a paired device can engage the kill switch of a host while an older release of this
 * desktop is on its way or is owed. The desktop notes up to which time a person here released the
 * switch of the host itself, so that a release lifts no later one (L24b §5.26, R5616).
 */
export const seenSwitches: Migration = {
  id: '20261231000800_seen_switches',
  sql: `
ALTER TABLE host_sync ADD COLUMN kill_switch_seen INTEGER NOT NULL DEFAULT 0
  CHECK (kill_switch_seen >= 0);
`,
};
