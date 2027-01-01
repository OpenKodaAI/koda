import type { AgentStatus } from '@/design-system/primitives';
import type { StatusSnapshotEntity } from '@/services';

/** CI state as a status glyph (`unknown` is a quiet idle glyph, L22 §9). */
export const ciStatus: Record<NonNullable<StatusSnapshotEntity['ci']>, AgentStatus> = {
  passing: 'done',
  failing: 'failed',
  pending: 'working',
  unknown: 'idle',
};
