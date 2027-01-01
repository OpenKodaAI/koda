import { createHash } from 'node:crypto';
import { KodaError } from '../../kernel';
import { INSTRUCTION_PATHS } from '../../sandbox';
import { isWithin, rulesOf, sha256Hex, type Workspace } from '../../workspace';
import type { M3Area } from './m3';
import type { Kernel } from './types';

/**
 * Instruction files that a command changed on a host (L09 §5.15 effect 2). As on this computer, a
 * command cannot be asked before it writes one, so the new version waits for a person: until then no
 * agent reads it. A host is asked what changed only when the session is not clean (R4859).
 */

const RULES = [...INSTRUCTION_PATHS, 'SKILL.md', 'skills'].map((name) => `/${name.toLowerCase()}/`);

interface Changed {
  path: string;
  sha256: string;
}
interface Decision {
  fingerprint: string;
  allowed: number;
}
/** The name of a file of a host in the table that has the files of this computer too. */
const keyOf = (hostId: string, path: string) =>
  createHash('sha256').update(`ssh://${hostId}${path}`).digest('hex');
const denied = () =>
  new KodaError('guardrail.denied', { params: { reason: 'persistent_instructions' } });

export function isHostInstruction(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    if (!isWithin(path, root)) return false;
    const below = `/${rulesOf(root).relative(root, path).replaceAll('\\', '/').toLowerCase()}/`;
    return RULES.some((rule) => below.includes(rule));
  });
}

export function hostInstructions(k: Kernel, m3: Pick<M3Area, 'guardrails' | 'safety'>) {
  const { conn } = k.db;
  const latest = conn.prepare<[string], Decision>(`
    select f.fingerprint,
      (a.kind = 'instructions.write' and a.blocking = 0 and a.run_id = c.run_id and a.step_id is null
       and a.state = 'answered' and a.answer = 'allow-once') as allowed
    from sandbox_instruction_files f join sandbox_commands c on f.command_id = c.id
    left join approvals a on c.approval_id = a.id
    where f.path = ? order by f.rowid desc limit 1`);
  const runOf = conn.prepare<[string], { agent_id: string; session_id: string }>(
    'select agent_id, session_id from runs where id = ?',
  );
  const decision = (hostId: string, path: string) => latest.get(keyOf(hostId, path));

  /** Whether an agent may read this version. */
  function readable(hostId: string, { path, sha256 }: Changed): boolean {
    const found = decision(hostId, path);
    return !found || (found.allowed === 1 && found.fingerprint === sha256);
  }

  return {
    readable,
    /** Whether somebody has to look at what a command of this run changed. */
    wanted(runId: string): boolean {
      const run = runOf.get(runId);
      return !!run && m3.guardrails.policy.taint.state(run.session_id) !== 'clean';
    },
    /** One review for all that one command changed. */
    changed({ runId, hostId }: { runId: string; hostId: string }, files: readonly Changed[]): void {
      const run = runOf.get(runId);
      const scope = run && m3.guardrails.scope(runId, run.session_id, run.agent_id);
      if (!scope) return;
      const found = files.filter(
        (file) =>
          isHostInstruction(file.path, scope.write) &&
          !(decision(hostId, file.path) && readable(hostId, file)),
      );
      if (!found.length) return;
      const id = k.ids.ulid();
      const now = k.clock.now();
      k.db.write((tx) => {
        const { approvalId } = m3.safety.approvals.raise(
          {
            kind: 'instructions.write',
            postCommand: true,
            ...{ runId, stepId: null, toolName: 'shell' },
            details: {
              rows: [{ labelKey: 'guardrails.detail.reviewFiles', value: String(found.length) }],
              external: false,
              global: false,
            },
            options: ['allow-once', 'deny'],
            reasonCodes: ['persistent_instructions'],
          },
          tx,
        );
        tx.conn
          .prepare(
            `insert into sandbox_commands
               (id, run_id, roots, started_at, finished_at, approval_id, scan_complete)
             values (?, ?, '[]', ?, ?, ?, 1)`,
          )
          .run(id, runId, now, now, approvalId);
        const insert = tx.conn.prepare(
          'insert into sandbox_instruction_files (command_id, path, fingerprint) values (?, ?, ?)',
        );
        for (const { path, sha256 } of found) insert.run(id, keyOf(hostId, path), sha256);
      });
    },
    /** The files of a host for an agent, without the versions that nobody has seen. */
    guarded(hostId: string, workspace: Workspace): Workspace {
      async function check(path: string) {
        const real = await workspace.realpath(path);
        if (!decision(hostId, real)) return;
        const sha256 = sha256Hex(await workspace.readFile(real));
        if (!readable(hostId, { path: real, sha256 })) throw denied();
      }
      // What it is stays a question to the host at the time of the call.
      return Object.assign(Object.create(workspace) as Workspace, {
        async read(path) {
          await check(path);
          return workspace.read(path);
        },
        async readFile(path, range) {
          await check(path);
          const bytes = await workspace.readFile(path, range);
          // The file may have changed between the two.
          await check(path);
          return bytes;
        },
        async copy(from, to, how) {
          await check(from);
          return workspace.copy(from, to, how);
        },
        async *search(opts) {
          const seen = new Map<string, boolean>();
          for await (const match of workspace.search(opts)) {
            const { path } = match;
            let shown = seen.get(path);
            if (shown === undefined) {
              shown = await check(rulesOf(opts.root).resolve(opts.root, path)).then(
                () => true,
                () => false,
              );
              seen.set(path, shown);
            }
            if (shown) yield match;
          }
        },
      } satisfies Partial<Workspace>);
    },
  };
}
export type HostInstructions = ReturnType<typeof hostInstructions>;
