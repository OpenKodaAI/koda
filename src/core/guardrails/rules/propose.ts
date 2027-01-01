import { posix } from 'node:path';
import type { ReasonCode, RuleFields } from '@koda/contracts/entities/guardrails';
import type { Id } from '@koda/contracts/ids';
import { handedOnAsWritten } from '../argv/types';
import { isWrapperProgram } from '../argv/wrappers';
import type { Analysis } from '../decide/analyse';
import type { CallFacts } from '../decide/types';
import { toSlashes } from './glob';
import type { PathRule } from './matchers';

/**
 * The narrowest rule "Always allow" proposes (L09 §5.7.1): a sensitive read → a `path` read rule
 * of that file; a send → its `recipient`; a command → program + first positional argument with
 * `rest: 'any'` (wrappers: the full argv, `rest: 'none'`); a file write → `dir/**`; other tools →
 * `tool`. Null when no rule can express the call (an opaque line, several commands, `shell` as a
 * tool): then "Always allow" is not offered.
 */

function pathRule(path: string, access: PathRule['access']): PathRule {
  const name = toSlashes(path);
  const scope = access === 'read' ? 'file' : 'directory';
  if (/[?*\\]/.test(name)) return { kind: 'literal_path', path: name, access, scope };
  return { kind: 'path', glob: scope === 'file' ? name : `${name}/**`, access };
}

function commandRule(a: Analysis, agentId: Id<'agt'> | null): RuleFields | null {
  const line = a.line;
  const command = line?.commands[0];
  if (line?.exactArgv && command?.program) {
    const [program = '', ...args] = line.exactArgv;
    return { agentId, effect: 'allow', matcher: { kind: 'command', program, args, rest: 'none' } };
  }
  if (!line || line.opaque || line.commands.length !== 1 || !command?.program || !command.base)
    return null;
  if (command.assignments.length > 0 || command.redirects.length > 0) return null;
  if (!command.program.literal) return null;
  if (command.args.some((w) => !handedOnAsWritten(w, line.target))) return null;
  const program = command.program.text;
  const argv = command.args.map((w) => w.text);
  // A leading option may consume the apparent positional argument. Keep exactly the
  // approved argv: `{ program, args: [], rest: 'any' }` would allow the whole program (adv-m3 #14).
  if (isWrapperProgram(command.base) || !argv[0] || argv[0].startsWith('-')) {
    return {
      agentId,
      effect: 'allow',
      matcher: { kind: 'command', program, args: argv, rest: 'none' },
    };
  }
  const args = argv.slice(0, 1);
  return { agentId, effect: 'allow', matcher: { kind: 'command', program, args, rest: 'any' } };
}

export function proposeRule(
  call: CallFacts,
  a: Analysis,
  reasons: readonly ReasonCode[],
  agentId: Id<'agt'> | null,
  dynamicClasses: boolean,
  /** Sensitive read targets no read rule covers yet; one rule can cover only one of them. */
  uncoveredSensitive: readonly string[],
): RuleFields | null {
  if (reasons.includes('sensitive_file')) {
    const [file] = uncoveredSensitive;
    return file && uncoveredSensitive.length === 1 && !a.scanFound
      ? { agentId, effect: 'allow', matcher: pathRule(file, 'read') }
      : null;
  }
  if (call.recipient && reasons.includes('new_recipient')) {
    return { agentId, effect: 'allow', matcher: { kind: 'recipient', ...call.recipient } };
  }
  if (a.line) return commandRule(a, agentId);
  const writes = a.paths.filter((p) => p.access !== 'read');
  const access = writes[0]?.access;
  if (call.fileTool && access) {
    if (writes.some((p) => p.access !== access)) return null;
    const dirs = new Set(writes.map((p) => posix.dirname(toSlashes(p.path))));
    if (dirs.size !== 1) return null;
    const [dir] = dirs;
    if (!dir) return null;
    return {
      agentId,
      effect: 'allow',
      matcher: pathRule(dir, access),
    };
  }
  if (call.toolName === 'shell' || dynamicClasses) return null;
  return { agentId, effect: 'allow', matcher: { kind: 'tool' }, toolName: call.toolName };
}
