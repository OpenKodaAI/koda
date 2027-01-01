import { refetchMounted, runCommand, seedCache, type CommandPath, type InputOf } from '@/services';
import type { TaskWorkflow } from '@/domain';

type WorkflowPath = Extract<CommandPath, `workflow.${string}`>;

/**
 * Runs a workflow command. Each one answers with the whole workflow, which every screen then reads;
 * `undefined` means the Core refused and the user was told why.
 */
export async function changeWorkflow<P extends WorkflowPath>(
  path: P,
  input: InputOf<P>,
): Promise<TaskWorkflow | undefined> {
  try {
    const workflow = await runCommand(path, input);
    seedCache('workflow.get', {}, workflow as never);
    // Tasks carry label names and state ids, so a rename or a removal reaches them too.
    if (path !== 'workflow.setRule' && path !== 'workflow.reorderState')
      void refetchMounted('tasks.list');
    return workflow as TaskWorkflow;
  } catch {
    return undefined;
  }
}
