import type { MessageRef } from '@koda/contracts/errors';

/**
 * Where command failures surface (L30 §5.4 rule 5): the toast store (#2, `design-system`) and the
 * "Changed elsewhere" notice. The services layer may not import the design system, so the app
 * registers a sink at start-up; until then failures are only logged.
 */
export interface CommandFeedback {
  /** A toast with a translated message (`error.message`, or a `common.*` key). */
  toast(message: MessageRef): void;
  /** The "Changed elsewhere" notice of an edit conflict (`common.changed_elsewhere`). */
  notice(message: MessageRef): void;
}

const fallback: CommandFeedback = {
  toast: (message) => console.warn('[koda] command failed', message.key),
  notice: (message) => console.warn('[koda] command conflict', message.key),
};

let sink: CommandFeedback = fallback;

export function setCommandFeedback(next: CommandFeedback | undefined): void {
  sink = next ?? fallback;
}

export function commandFeedback(): CommandFeedback {
  return sink;
}

/** Message keys the data layer emits (strings live in the renderer's `common` namespace). */
export const DATA_LAYER_KEYS = {
  offlineActionFailed: 'common.offline_action_failed',
  changedElsewhere: 'common.changed_elsewhere',
  localOnly: 'common.local_only',
  reconnecting: 'common.core_reconnecting',
  comingSoon: 'common.coming_soon',
  lastSeen: 'common.core_last_seen',
} as const;
