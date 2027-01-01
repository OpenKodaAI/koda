import { join as joinHere, posix } from 'node:path';
import type { ApprovalKind } from '@koda/contracts/entities/approval';
import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Db } from '../../db';
import { protectedRecord } from '../context/protection';
import { isGuardedName, type DecisionFacts } from '../../guardrails';
import type { ToolScope } from '../ports';
import { renderTargets } from '../ui/render-check';
import type { AnyToolSpec, ToolCtx } from '../registry/spec';

/**
 * The call facts `decide` needs beyond the canonical args (L09 §5.1; adv-m3 guardrails #3, #4),
 * built in the prepare step from the `ToolSpec` and the validated input, with every path
 * resolved through the run's scope (§5.9 steps 1–2):
 *
 * - file tools (`group: 'files'`): `fileTool`, each path target with its access (a move writes
 *   both ends, `delete_path` deletes, `recursive` sets `recursiveDelete`), so steps 4, 5, 17
 *   (instruction files such as `AGENTS.md`, `CLAUDE.md`, `.claude/**`), 18 and 20 and the
 *   `execute` class of CI and hook paths apply;
 * - `persistence` from the spec (step 15–17);
 * - `shell`: the command line as validated (never the redacted copy), the working directory
 *   (realpath) and the names of the variables set out of band;
 * - native fetches and blocks: every remote URL (step 23), and every local image or file
 *   resolved as a read (steps 3 and 18).
 *
 * Compute protected records against the current run, including each explicit replay.
 */

interface PathField {
  field: string;
  access: 'read' | 'write' | 'delete';
}

const FETCH_TOOLS = new Set(['web_fetch', 'browser_open']);

const record = (input: unknown): Record<string, unknown> =>
  input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/** Which fields of a file tool's input are paths, and how the call touches each. */
function pathFields(spec: AnyToolSpec, classes: readonly ToolClass[]): PathField[] {
  if (spec.name === 'move_path') {
    return [
      { field: 'from', access: 'write' },
      { field: 'to', access: 'write' },
    ];
  }
  const access = classes.includes('delete')
    ? 'delete'
    : classes.includes('write')
      ? 'write'
      : 'read';
  return [
    { field: 'path', access },
    { field: 'from', access: classes.includes('write') ? 'write' : 'read' },
    { field: 'to', access: 'write' },
  ];
}

/** Every `http(s)` URL among the native fetch inputs. */
function remoteUrls(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || out.length >= 100) return out;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) remoteUrls(item, out, depth + 1);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) remoteUrls(item, out, depth + 1);
  }
  return out;
}

async function resolved(scope: ToolScope, path: string, access: 'read' | 'write') {
  try {
    return (await scope.resolvePath(path, access)).real;
  } catch {
    // The executor's own §5.9 check fails the call; `decide` sees the path as written, which
    // it folds against the working root.
    return null;
  }
}

const MOVED_CAP = 10_000;
const AT_ONCE = 64;

/**
 * The guarded names that a moved folder brings to its new place (L09 §5.15). Every name counts, an
 * ignored one too. A repository in it stays one, and packages are not instructions.
 */
async function placedBy(
  { workspace, hostId }: ToolScope,
  from: string,
  to: string,
): Promise<DecisionFacts['placed']> {
  const kindOf = async (path: string) => (await workspace.lstat(path).catch(() => null))?.kind;
  if ((await kindOf(from)) !== 'dir') return undefined;
  const join = hostId === null ? joinHere : posix.join;
  const paths: string[] = [];
  const folders = [''];
  for (let seen = 0; ;) {
    const folder = folders.pop();
    if (folder === undefined) return { paths, capped: false };
    const names = await workspace.readNames(join(from, folder)).catch(() => null);
    if (!names || (seen += names.length) > MOVED_CAP) return { paths, capped: true };
    const entries = names.map((name) => join(folder, name));
    paths.push(...entries.map((entry) => join(to, entry)).filter(isGuardedName));
    const open = entries.filter((_, k) => !['.git', 'node_modules'].includes(names[k] ?? ''));
    for (let k = 0; k < open.length; k += AT_ONCE) {
      const some = open.slice(k, k + AT_ONCE);
      const kinds = await Promise.all(some.map((entry) => kindOf(join(from, entry))));
      folders.push(...some.filter((_, n) => kinds[n] === 'dir'));
    }
  }
}

export async function decisionFactsFor(
  spec: AnyToolSpec,
  input: unknown,
  classes: readonly ToolClass[],
  ctx: ToolCtx,
  db: Db,
): Promise<DecisionFacts> {
  const { scope } = ctx;
  const args = record(input);
  const facts: DecisionFacts = {};
  if (spec.persistence) {
    // No tool changes agent instructions (L08 §5.10): `instructions` asks like a routine.
    facts.persistence = spec.persistence === 'instructions' ? 'routine' : spec.persistence;
    facts.protectedRecord = protectedRecord(db, spec.name, args, ctx);
  }
  if (spec.group === 'files') {
    facts.fileTool = true;
    const paths: { path: string; access: 'read' | 'write' | 'delete' }[] = [];
    for (const { field, access } of pathFields(spec, classes)) {
      const raw = text(args[field]);
      if (raw === null) continue;
      const real = await resolved(scope, raw, access === 'read' ? 'read' : 'write');
      paths.push({ path: real ?? raw, access });
    }
    facts.paths = paths;
    const [from, to] = paths;
    const placed =
      spec.name === 'move_path' && from && to
        ? await placedBy(scope, from.path, to.path)
        : undefined;
    if (placed) facts.placed = placed;
    facts.recursiveDelete = classes.includes('delete') && args.recursive === true;
  }
  if (spec.name === 'shell' && text(args.command) !== null) {
    const cwd = await resolved(scope, text(args.cwd) ?? '.', 'read');
    const env = Object.keys(record(args.env));
    // The validated line itself, never the redacted copy `decide`'s args carry: a secret-shaped
    // string must not hide a second command (adv-m3 round 2 N1).
    facts.shell = { line: text(args.command) ?? '', ...(cwd !== null ? { cwd } : {}), env };
  }
  if (spec.name === 'render_block') {
    const { paths, urls } = renderTargets(input, scope.renderArtifact?.select);
    facts.urls = urls;
    facts.paths = await Promise.all(
      paths.map(async (raw) => ({
        path: (await resolved(scope, raw, 'read')) ?? raw,
        access: 'read' as const,
      })),
    );
  }
  if (FETCH_TOOLS.has(spec.name)) facts.urls = remoteUrls(input);
  return facts;
}

/**
 * The approval kind of an `ask` (L09 §5.8.1): a `persistent_instructions` reason is an
 * `instructions.write` approval (Allow once / Deny, never a rule); every other native ask is
 * `tool`. The memory and skill kinds are raised by their tools' proposal mode (L11, L12).
 */
export function approvalKindFor(reasons: readonly ReasonCode[]): ApprovalKind {
  return reasons.includes('persistent_instructions') ? 'instructions.write' : 'tool';
}
