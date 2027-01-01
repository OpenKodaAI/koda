import { lstatSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';
import { isId } from '@koda/contracts/ids';
import { RuntimeKindSchema } from '@koda/contracts/entities/runtime';
import type { WriteTx } from '../../db';
import type { ProjectAccess } from '../../code';
import type { EngineRuns } from '../../engine';
import { realpathAll } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ExternalKind } from '../../runtimes';
import type { Secrets } from '../../secrets';
import { skillDirectories } from '../../skills';
import type { AttachmentModel } from '../../uploads';
import { insideGitDir, isWithin, rootsGuard, type Workspace } from '../../workspace';
import type { buildContent } from './content';
import { machineDenylist } from './guardrails';
import { runtimeParticipant } from './m6-runtime-member';
import type { Late } from './late';
import type { M3Area } from './m3';
import type { Kernel } from './types';

export interface RuntimeFilesDeps {
  triggerSession?(
    db: Pick<WriteTx, 'conn'>,
    sessionId: string,
    messageId: string,
  ): string | undefined;
  content: ReturnType<typeof buildContent>;
  m3: M3Area;
  runs: Late<EngineRuns>;
  secrets: Secrets;
  sessionTarget?: ProjectAccess['sessionTarget'];
  profileOf?: (modelId: string) => AttachmentModel | undefined;
}
export interface SkillProbe {
  agentId: string;
  sessionId?: string | undefined;
  hostId?: string | null | undefined;
  runtime: string;
  external?: boolean | undefined;
}
export interface RuntimeFileRequest {
  agentId: string;
  sessionId: string;
  conversationId: string;
  external: boolean;
  target: { runtime: ExternalKind; hostId: string | null };
  cwd: string;
  workspace: Workspace;
  valid(): boolean;
  writeRoots?: readonly string[];
  gitCommonDir?(): string | undefined;
}
export function refused(): never {
  throw new KodaError('guardrail.denied');
}

function outputOf(d: RuntimeFilesDeps, id: string) {
  const configured = d.content.agents.configuredOutput?.(id);
  if (!configured) return;
  const [root] = realpathAll([configured]);
  if (root) return normalize(root);
}

export function fileAuthority(k: Kernel, d: RuntimeFilesDeps) {
  const denylist = machineDenylist(k);
  const pin = k.db.conn.prepare(`select 1 from runtime_sessions
    where session_id=? and agent_id=? and runtime=? and cwd=? and host_id is null
    and drive='local' and state!='lost'`);
  function generated(path: string) {
    const denied = denylist(),
      fold = process.platform !== 'linux';
    const guard = rootsGuard({
      readRoots: [path],
      writeRoots: [],
      denylist: denied,
      caseInsensitive: fold,
    });
    return guard(path, 'read') === 'ok' && !denied.some((item) => isWithin(item, path, fold));
  }
  function active(input: RuntimeFileRequest, output: string) {
    const { sessionId, agentId, conversationId, cwd, external } = input;
    const facts = signedSession(sessionId, agentId);
    if (!facts || facts.conversationId !== conversationId || outputOf(d, agentId) !== output)
      return false;
    const expected = external
      ? join(output, 'external', conversationId)
      : (facts.worktree ?? output);
    return cwd === expected && !insideGitDir(cwd) && d.content.files.allowed(cwd) && input.valid();
  }
  function authorized(input: RuntimeFileRequest, runId: string, roots: readonly string[]) {
    const { sessionId, agentId, target, external, cwd, conversationId } = input;
    const facts = d.m3.guardrails.runs.forRun(runId);
    if (
      !facts?.agentMacValid ||
      // The files of a CLI on a host have their own keeper: `m10-host-cli-files.ts`.
      facts.hostId !== null ||
      facts.conversationId !== conversationId ||
      facts.runtime !== target.runtime ||
      (facts.instructionSource === 'external') !== external
    )
      return false;
    const scope = d.m3.guardrails.scope(runId, sessionId, agentId);
    if (!scope || normalize(scope.cwd) !== cwd) return false;
    const allowed = new Set(scope.write.map((path) => normalize(path)));
    const guard = rootsGuard({
      readRoots: [],
      writeRoots: scope.write,
      denylist: scope.denylist,
      caseInsensitive: scope.caseInsensitive,
    });
    return roots.every((path) => allowed.has(path) && guard(path, 'write') === 'ok');
  }
  function acquire(input: RuntimeFileRequest) {
    const { sessionId, agentId, target, external, cwd } = input;
    const outputDir = outputOf(d, agentId) ?? refused();
    if (k.config.safeMode || target.hostId !== null || !active(input, outputDir)) refused();
    const roots = [...new Set(input.writeRoots ?? (external ? [cwd] : [cwd, outputDir]))];
    const identities = new Map<string, string>();
    function sameRoot(path: string) {
      const known = identities.get(path);
      if (!lstatSync(path, { throwIfNoEntry: false })) return known === undefined && path !== cwd;
      const key = skillDirectories.key(path);
      if (!known) identities.set(path, key);
      return known === undefined || key === known;
    }
    let pinned = false;
    function valid(runId?: string) {
      try {
        if (!active(input, outputDir) || ![cwd, ...roots].every(sameRoot)) return false;
        if ((pinned || runId) && !pin.get(sessionId, agentId, target.runtime, cwd)) return false;
        return !runId || authorized(input, runId, roots);
      } catch {
        return false;
      }
    }
    if (!valid()) refused();
    return {
      outputDir,
      roots,
      valid,
      bind(runId: string) {
        if (
          !valid(runId) ||
          !k.db.conn.prepare("select 1 from runs where id=? and status='running'").get(runId)
        )
          refused();
        pinned = true;
      },
    };
  }

  function common(input: RuntimeFileRequest) {
    if (input.external) return;
    const facts = signedSession(input.sessionId, input.agentId);
    if (!facts?.repoRoot || facts.worktree !== input.cwd) return;
    const path = join(facts.repoRoot, '.git');
    if (input.gitCommonDir?.() === path) return path;
  }
  function project(root: string) {
    const worktrees = k.db.conn.prepare<[string], { id: string }>(
      "select id from worktrees where state='ready' and path=?",
    );
    for (const { id } of worktrees.all(root)) {
      const target = d.sessionTarget?.(id);
      if (target?.root === root && target.hostId === null && target.worktreeId === id) return true;
    }
    return false;
  }
  function inactive(root: string) {
    if (insideGitDir(root) || !d.content.files.allowed(root)) return false;
    if (project(root)) return true;
    for (const id of d.content.agents.ids()) {
      const output = d.content.agents.output(id);
      if (output === root) return true;
      const conversation = basename(root);
      if (!output || !isId('cnv', conversation) || dirname(root) !== join(output, 'external'))
        continue;
      if (
        k.db.conn
          .prepare(
            `select 1 from conversations c join agents a on a.id=?
              where c.id=? and c.deleted_at is null and ${runtimeParticipant}`,
          )
          .get(id, conversation)
      )
        return true;
    }
    return false;
  }
  function signedSession(sessionId: string, agentId: string) {
    if (k.config.safeMode || d.secrets.vault.state() !== 'unlocked') return;
    const facts = d.m3.guardrails.runs.forSession(sessionId, agentId);
    if (
      !facts?.agentMacValid ||
      !facts.conversationId ||
      facts.hostId !== null ||
      facts.agentId !== agentId
    )
      return;
    return {
      conversationId: facts.conversationId,
      worktree: facts.worktree,
      repoRoot: facts.repoRoot,
    };
  }
  const restricted = k.db.conn.prepare(`select 1 from conversations c where id=? and
      (origin='bridge' or exists(select 1 from runs r where r.session_id=?
       and r.instruction_source='external' and r.status in ('running','waiting_input','waiting_approval','queued','held')))`);
  function destination(input: SkillProbe, sessionId: string) {
    const facts = signedSession(sessionId, input.agentId);
    if (!facts) return;
    const output = outputOf(d, input.agentId);
    if (!output) return;
    const ownOnly = restricted.get(facts.conversationId, sessionId);
    const external = Boolean(ownOnly || input.external);
    if (ownOnly && input.external === false) return;
    const root = external
      ? join(output, 'external', facts.conversationId)
      : (facts.worktree ?? output);
    if (insideGitDir(root) || !d.content.files.allowed(root)) return;
    return {
      external,
      root,
      ...(facts.repoRoot && !external ? { gitCommonDir: join(facts.repoRoot, '.git') } : {}),
    };
  }
  function preview(input: SkillProbe) {
    const runtime = RuntimeKindSchema.safeParse(input.runtime);
    if (!runtime.success || runtime.data === 'native' || !input.sessionId || input.hostId != null)
      return;
    const target = destination(input, input.sessionId);
    if (target) return { runtime: runtime.data, ...target };
  }
  return { acquire, inactive, generated, common, preview };
}
