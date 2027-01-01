import type { ArtifactRun } from '../../artifacts';
import { KodaError } from '../../kernel';
import type { fileAuthority, RuntimeFileRequest, RuntimeFilesDeps } from './m6-runtime-files-scope';
import type { Kernel } from './types';

type Scope = ReturnType<ReturnType<typeof fileAuthority>['acquire']>;

export async function observeTurn(
  k: Kernel,
  d: RuntimeFilesDeps,
  input: RuntimeFileRequest,
  scope: Scope,
  runId: string,
) {
  const { agentId, conversationId, external, cwd } = input;
  const { roots, outputDir } = scope;
  const output = external ? cwd : outputDir;
  const settle = roots.includes(output)
    ? await d.content.artifacts.beginCliTurn(agentId, outputDir)
    : undefined;
  let observed: ArtifactRun | undefined;
  try {
    if (!scope.valid(runId)) throw new KodaError('guardrail.denied');
    const command = await d.m3.procs.files.start({
      roots,
      runId,
      stepId: null,
      onChanges(paths, current) {
        if (!settle) return;
        const title = k.db.conn
          .prepare('select title from conversations where id=?')
          .pluck()
          .get(conversationId);
        observed = {
          runId,
          conversationId,
          external,
          changedPaths: new Set(paths),
          current,
          ...(typeof title === 'string' ? { conversationLabel: title } : {}),
        };
      },
    });
    return async () => {
      let committed = false;
      try {
        if (!scope.valid(runId)) throw new KodaError('guardrail.scope_race');
        await command.finish();
        committed = scope.valid(runId);
      } finally {
        await settle?.(committed ? observed : undefined);
      }
    };
  } catch (error) {
    await settle?.();
    throw error;
  }
}
