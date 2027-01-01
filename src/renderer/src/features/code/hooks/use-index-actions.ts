import { useState } from 'react';
import { useCommand } from '@/services';
import { treeInput, type SourceControlView } from '@/services/code';
import type { CommandFailure } from '../shared/CommandError';

const PATHS_PER_COMMAND = 5000;
type Action = 'stage' | 'unstage' | 'discard';
type Changes = SourceControlView['changes'];
function* batches(kind: Action, changes: Changes) {
  let paths: string[] = [];
  for (const change of changes) {
    const previous = kind === 'unstage' && change.status === 'renamed' && change.previousPath;
    // A partial reset would leave the source deletion staged if the next command failed.
    if (paths.length + (previous ? 2 : 1) > PATHS_PER_COMMAND) {
      yield paths;
      paths = [];
    }
    if (previous) paths.push(previous);
    paths.push(change.path);
  }
  if (paths.length) yield paths;
}

export type IndexActions = ReturnType<typeof useIndexActions>;
export function useIndexActions(id: string) {
  const stage = useCommand('code.stage');
  const unstage = useCommand('code.unstage');
  const discard = useCommand('code.discard');
  const [last, setLast] = useState<Action>();
  const commands = { stage, unstage, discard };
  const busy = Object.values(commands).some((cmd) => cmd.state === 'pending');
  const error: CommandFailure = last ? commands[last].error : undefined;
  async function apply(kind: Action, changes: Changes) {
    if (busy) return;
    setLast(kind);
    for (const paths of batches(kind, changes)) {
      const value = await commands[kind].run({ ...treeInput(id), paths });
      if (!value) break;
    }
  }
  return { apply, busy, error };
}
