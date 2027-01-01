import type { InputOf, OutputOf } from '@/services';

export type SourceLink = OutputOf<'taskSources.list'>[number];
export type SourcePreview = OutputOf<'taskSources.preview'>;
type Patch = InputOf<'taskSources.update'>['patch'];

/** What the editor changes. The switches that write to the tracker act on their own. */
export type SourceDraft = Pick<
  SourceLink,
  'importMode' | 'filter' | 'stateMap' | 'assigneeMap' | 'defaultAssigneeAgentId'
>;

export const draftOf = (link: SourceLink): SourceDraft => ({
  importMode: link.importMode,
  filter: link.filter,
  stateMap: link.stateMap,
  assigneeMap: link.assigneeMap,
  defaultAssigneeAgentId: link.defaultAssigneeAgentId,
});

export const newDraft = (preview: SourcePreview): SourceDraft => ({
  importMode: 'manual',
  filter: '',
  stateMap: preview.defaultStateMap,
  assigneeMap: {},
  defaultAssigneeAgentId: null,
});

/** Only what the person changed, so a change made elsewhere meanwhile stays. */
export function patchOf(before: SourceDraft, now: SourceDraft): Patch {
  const keys = Object.keys(now) as (keyof SourceDraft)[];
  return Object.fromEntries(
    keys
      .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(now[key]))
      .map((key) => [key, now[key]]),
  );
}

/** Only these links have a pass of their own to start (L17 §5.10.5). */
export const canSyncNow = (link: SourceLink) =>
  link.state === 'active' && (link.twoWay || link.transport === 'mcp');
