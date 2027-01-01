import { join } from 'node:path';
import type { CliDeps, CliLease } from '../../engine';
import { KodaError } from '../../kernel';
import type { ExternalStart } from '../../runtimes';
import type { buildLibraries } from './libraries';
import type { M3Area } from './m3';
import type { HostCliFiles } from './m10-host-cli-files';
import type { buildCode } from './m6-code';
import type { runtimeAccess } from './m6-runtime-access';
import type { RunnerArea } from './runner';

type LeaseRequest = Parameters<CliDeps['lease']>[0];

interface Deps {
  runner: Pick<RunnerArea, 'scopes'>;
  m3: Pick<M3Area, 'guardrails'>;
  code: Pick<ReturnType<typeof buildCode>, 'projects'>;
  files: Pick<ReturnType<typeof buildLibraries>['runtimeFiles'], 'lease'>;
  access: Pick<ReturnType<typeof runtimeAccess>, 'current'>;
  /** The files of a CLI that works on an SSH host. */
  hostFiles: Pick<HostCliFiles, 'lease'>;
}
function stale(): never {
  throw new KodaError('runtime.ack_stale');
}
function matches(start: ExternalStart, request: LeaseRequest, file: CliLease) {
  const { agentId, sessionId, target } = request;
  return (
    sessionId === start.sessionId &&
    agentId === start.agentId &&
    start.credentialId === target.credentialId &&
    start.installation === target.installation &&
    start.permissionMode === target.mode &&
    start.hostId === target.hostId &&
    start.cwd === file.cwd &&
    !start.signal.aborted &&
    file.valid()
  );
}

export function runtimeLeases({ runner, m3, code, files, access, hostFiles }: Deps) {
  // The pool keeps the checkout between turns. Run IDs are short-lived and are not lease keys.
  const owners = new WeakMap<
    ExternalStart['workspace'],
    { request: LeaseRequest; file: CliLease }
  >();
  const lease: CliDeps['lease'] = async (request) => {
    const { agentId, sessionId, runId, target, signal } = request;
    const current = () => access.current(request, target);
    if (signal.aborted || !current()) stale();
    const { workspace, workingRoot, tempDir } = await runner.scopes.forRun(
      runId,
      sessionId,
      agentId,
    );
    const scope = m3.guardrails.scope(runId, sessionId, agentId);
    if (signal.aborted || !scope || scope.cwd !== workingRoot || !current()) stale();
    // Policy uses forward slashes on Windows. The CLI and run temp directory use native paths.
    const nativePath = (path: string) =>
      workspace.platform === 'win32' ? path.replaceAll('/', '\\') : path;
    const checkout = scope.worktreeId;
    const asked = {
      agentId,
      sessionId,
      target,
      external: request.external,
      conversationId: request.conversationId,
      workspace,
      cwd: nativePath(workingRoot),
      valid: current,
      writeRoots: scope.write.map(nativePath).filter((root) => root !== tempDir),
      ...(checkout
        ? {
            gitCommonDir: () => join(code.projects.access.sessionTarget(checkout).mainRoot, '.git'),
          }
        : {}),
    };
    const file = target.hostId ? hostFiles.lease({ ...asked, runId, tempDir }) : files.lease(asked);
    owners.set(workspace, { request, file });
    return {
      ...file,
      async release() {
        owners.delete(workspace);
        await file.release();
      },
    };
  };
  function verify(start: ExternalStart) {
    const found = owners.get(start.workspace);
    if (!found || !matches(start, found.request, found.file)) stale();
    return found.request.target;
  }
  return { lease, verify };
}
