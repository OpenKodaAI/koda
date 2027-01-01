import { useState } from 'react';
import { errorCode, errorParams, runCommand, type CommandPath, type InputOf } from '@/services';

type ImportPath = Extract<CommandPath, 'tasks.importIssue' | 'tasks.importExternal'>;

/** Imports by row key; a row that is a task already (also when the Core says so) can be opened. */
export function useImport() {
  const [tasks, setTasks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string>();

  const run = async <P extends ImportPath>(key: string, path: P, input: InputOf<P>) => {
    setBusy(key);
    try {
      const task = await runCommand(path, input);
      setTasks((now) => ({ ...now, [key]: (task as { id: string }).id }));
    } catch (error) {
      const taskId = errorParams(error)?.['taskId'];
      if (errorCode(error) === 'tasks.already_imported' && typeof taskId === 'string')
        setTasks((now) => ({ ...now, [key]: taskId }));
    } finally {
      setBusy(undefined);
    }
  };
  return { tasks, busy, run };
}
