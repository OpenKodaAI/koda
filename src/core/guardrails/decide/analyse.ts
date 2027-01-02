import type { ToolClass } from '@koda/contracts/entities/tool';
import { dangerousCommand, writesGitConfig } from '../argv/dangerous';
import { bulkDeleteFolders } from '../argv/deletes';
import type { PathJudge } from '../argv/judge';
import { withCallEnv } from '../argv/command';
import { parseCommandLine } from '../argv/parse';
import { peeled } from '../argv/peel';
import { placedPaths, type Placed } from '../argv/places';
import { classifyReadOnly } from '../argv/readonly';
import { expandedCommands, type CommandLine } from '../argv/types';
import { inAny, insideGit, resolveAgainst, samePath } from '../paths/scope';
import { isInstructionFile, isSensitiveFile, isWorkflowFile } from '../paths/patterns';
import type { CallFacts, PathTarget, PolicyContext } from './types';

/**
 * What `decide` derives from a call before walking the §5.2 steps: the parsed shell line, its
 * read-only classification (§5.7.3, only with an active sandbox), the effective classes, every
 * path the call touches (tool targets and redirection targets), and the shell checks of steps
 * 17, 18, 20 and 21.
 */

export interface Analysis {
  line: CommandLine | null;
  /** The line as written, when `line` is the one that it hands to a shell (`argv/peel.ts`). */
  outer: CommandLine | null;
  classes: ToolClass[];
  paths: PathTarget[];
  /** Every sensitive-pattern read target (step 18 asks unless a read rule covers each). */
  sensitiveReads: string[];
  scanFound: boolean;
  dangerous: boolean;
  /** Publishes a package, or pushes where nobody can tell (step 21, not in Full access). */
  publishReview: boolean;
  gitConfigWrite: boolean;
  instructionWrite: boolean;
  /** Literal recursive-delete targets of the shell line or of a recursive `delete_path`. */
  recursiveTargets: string[];
  judge: PathJudge;
}

export function judgeFor(ctx: PolicyContext, cwd: string = ctx.scope.cwd): PathJudge {
  const ci = ctx.scope.caseInsensitive;
  const real = ctx.realpath ?? ((abs: string) => abs);
  return {
    resolve: (text) => resolveAgainst(cwd, text),
    real,
    inReadRoots: (abs) => inAny(abs, ctx.scope.read, ci),
    inWriteRoots: (abs) => inAny(abs, ctx.scope.write, ci),
    isWriteRoot: (abs) => ctx.scope.write.some((root) => samePath(abs, root, ci)),
    insideGit,
    ...(ctx.gitRefs ? { gitRefs: ctx.gitRefs } : {}),
  };
}

/** Redirection targets that name the process's own streams, not a file. */
const STREAMS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin', '/dev/tty']);

function shellPaths(line: CommandLine, judge: PathJudge): PathTarget[] {
  const out: PathTarget[] = [];
  for (const command of expandedCommands(line)) {
    for (const redirect of command.redirects) {
      const target = redirect.target;
      if (!target?.literal || redirect.op === '2>&1' || STREAMS.has(target.text)) continue;
      out.push({
        path: judge.real(judge.resolve(target.text)),
        access: redirect.op === '<' ? 'read' : 'write',
      });
    }
  }
  return out;
}

/** Every name that is at its new place after the line has run, with what a moved folder holds. */
function placedNames(placed: readonly Placed[], ctx: PolicyContext): string[] {
  return placed.flatMap(({ from, to }) => [
    to,
    ...(from === undefined ? [] : (ctx.namesUnder?.(from) ?? []).map((name) => `${to}/${name}`)),
  ]);
}

export function sandboxApplies(call: CallFacts, ctx: PolicyContext): boolean {
  return ctx.sandbox.active && !call.unconfinedRuntime;
}

/** `edit_file` tells what a file holds: a text that is not there, or is there twice, is an error. */
export const readsWhatItChanges = (call: CallFacts): boolean => call.toolName === 'edit_file';

export function analyse(call: CallFacts, ctx: PolicyContext): Analysis {
  const cwd = call.command?.cwd ?? ctx.scope.cwd;
  const judge = judgeFor(ctx, cwd);
  const classes = new Set<ToolClass>(call.classes);
  const paths: PathTarget[] = [...call.paths];
  let line: CommandLine | null = null;
  let outer: CommandLine | null = null;
  let scanFound = false;
  let dangerous = !!(call.git?.skipHooks || call.git?.force);
  let publishReview = false;
  let gitConfigWrite = false;
  let instructionWrite = false;
  const recursiveTargets: string[] = [];
  /** Sensitive files of a line that is not read-only and whose reader is known (§5.7.3). */
  const unsureReads: string[] = [];
  if (call.command) {
    line = withCallEnv(
      parseCommandLine(call.command.line, call.command.target),
      call.command.env ?? [],
    );
    if (call.command.inexact) {
      // Rebuilt from redacted args: not what runs, so nothing in it is read (round 2 N1).
      line = { ...line, opaque: true };
      delete line.exactArgv;
    }
    // With variables of the call, or a text that Koda changed, it is not the line that runs.
    const asSent = !call.command.inexact && !call.command.env?.length;
    const inner = asSent ? peeled(line) : null;
    if (inner) [outer, line] = [line, inner];
    paths.push(...shellPaths(line, judge));
    // A working directory outside the read roots is a read outside them (adv-m3 #3).
    if (call.command.cwd !== undefined && !inAny(cwd, ctx.scope.read, ctx.scope.caseInsensitive)) {
      classes.add('read');
      paths.push({ path: cwd, access: 'read' });
    }
    const sandboxed = sandboxApplies(call, ctx) && line.target === 'posix' && !outer;
    const ro = sandboxed ? classifyReadOnly(line, judge) : null;
    let readOnly = ro?.readOnly === true;
    const reads = ro && (ro.readOnly || ro.unsure) ? ro : null;
    for (const { path, ...how } of reads?.scanPaths ?? []) {
      const scan = ctx.sensitiveUnder(path, how);
      if (scan === 'over_cap') readOnly = false;
      if (scan === 'found') scanFound = true;
    }
    if (reads && readOnly) {
      if (classes.delete('execute')) classes.add('read');
      paths.push(...reads.readPaths.map((path) => ({ path, access: 'read' as const })));
    } else if (reads) {
      unsureReads.push(...reads.readPaths.filter(isSensitiveFile));
    }
    const danger = dangerousCommand(line, judge);
    dangerous ||= danger.dangerous || call.command.inexact === true;
    publishReview = danger.review;
    if (danger.publish) classes.add('publish');
    const placed = placedPaths(line, judge);
    // A repository that is moved or copied whole stays one, so only the place itself counts here.
    gitConfigWrite = writesGitConfig(line, judge) || placed.some(({ to }) => judge.insideGit(to));
    instructionWrite = placedNames(placed, ctx).some(isInstructionFile);
    for (const command of expandedCommands(line))
      recursiveTargets.push(...bulkDeleteFolders(command, judge));
  }
  if (call.recursiveDelete) {
    recursiveTargets.push(...call.paths.filter((p) => p.access === 'delete').map((p) => p.path));
  }
  const fileWrites = call.fileTool ? paths.filter((p) => p.access !== 'read') : [];
  const held = call.placed?.paths ?? [];
  // §5.15 "Independent of taint": CI and hook config written by a file tool runs code later. A
  // moved folder with too much in it may hold some.
  if (call.placed?.capped || [...fileWrites.map((p) => p.path), ...held].some(isWorkflowFile))
    classes.add('execute');
  instructionWrite ||=
    call.skillFolderWrite ||
    held.some(isInstructionFile) ||
    fileWrites.some((p) => isInstructionFile(p.path));
  // A new name must not be the way to read a sensitive file without a card.
  const [from, to] = call.paths;
  if (call.toolName === 'move_path' && from && to && !isSensitiveFile(to.path))
    unsureReads.push(...[from.path].filter(isSensitiveFile));
  // Its answer says whether a text is in the file, so it reads the file before it changes it.
  if (readsWhatItChanges(call))
    unsureReads.push(...call.paths.map((p) => p.path).filter(isSensitiveFile));
  const sensitiveReads = [
    ...new Set([
      ...paths.filter((p) => p.access === 'read' && isSensitiveFile(p.path)).map((p) => p.path),
      ...unsureReads,
    ]),
  ];
  return {
    line,
    outer,
    classes: [...classes],
    paths,
    sensitiveReads,
    scanFound,
    dangerous,
    publishReview,
    gitConfigWrite,
    instructionWrite,
    recursiveTargets,
    judge,
  };
}
