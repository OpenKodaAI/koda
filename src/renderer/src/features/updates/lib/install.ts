import { errorCode, errorParams, runCommand } from '@/services';
import { useUpdates } from './store';

/**
 * "Restart to update" (L01 §5.5). With agents that work the Core refuses, and a person is asked.
 * `quiet`: a version that waits for them tries again, and nobody is asked.
 */
export async function restartToUpdate(how: 'ask' | 'force' | 'quiet' = 'ask'): Promise<void> {
  const { set } = useUpdates.getState();
  try {
    await runCommand(
      'updates.install',
      { force: how === 'force' },
      { handled: ['app.runs_active'] },
    );
    set({ waiting: undefined, gate: undefined });
  } catch (error) {
    if (errorCode(error) !== 'app.runs_active') return set({ waiting: undefined, gate: undefined });
    const count = errorParams(error)?.['count'];
    if (how === 'ask') set({ gate: typeof count === 'number' ? count : 0 });
  }
}
