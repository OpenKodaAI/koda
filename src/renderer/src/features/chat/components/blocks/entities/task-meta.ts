import type { TaskPriority, TaskStatus } from '@/domain';
import type { AgentStatus } from '@/design-system/primitives';

export const taskGlyph: Record<TaskStatus, AgentStatus> = {
  backlog: 'idle',
  'needs-you': 'needs-you',
  planned: 'queued',
  'in-progress': 'working',
  'in-review': 'idle',
  done: 'done',
  cancelled: 'failed',
};

/** Filled bars of the priority glyph (urgent is drawn separately). */
export const priorityBars: Record<TaskPriority, number> = {
  urgent: 3,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};
