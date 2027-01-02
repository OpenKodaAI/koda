import { buildCommand, lineWords, type BuildState } from './command';
import { lexPosix } from './posix-lexer';
import { tokenizePwsh } from './pwsh';
import {
  expandedCommands,
  handedOnAsWritten,
  type CommandLine,
  type Redirect,
  type ShellTarget,
  type SimpleCommand,
  type Word,
} from './types';

/**
 * Parses a shell line for a target (L09 §5.7.2). `win32` lines go through the PowerShell
 * tokenizer only, never the POSIX one. Lines over 8 KB are opaque (§8 budget is for 8 KB).
 */

const MAX_LINE = 8_192;

function parsePosix(line: string): CommandLine {
  const { tokens, opaque } = lexPosix(line);
  const state: BuildState = { opaque };
  const commands: SimpleCommand[] = [];
  let words: Word[] = [];
  let redirects: Redirect[] = [];
  let pipeline = 0;
  let pendingRedirect: Redirect | null = null;
  const flush = () => {
    if (pendingRedirect) state.opaque = true;
    pendingRedirect = null;
    if (words.length > 0 || redirects.length > 0) {
      commands.push(buildCommand(words, redirects, pipeline, 'posix', state));
    }
    words = [];
    redirects = [];
  };
  for (const token of tokens) {
    if (token.type === 'word') {
      if (pendingRedirect) {
        pendingRedirect.target = token.word;
        pendingRedirect = null;
      } else {
        words.push(token.word);
      }
      continue;
    }
    if (token.type === 'redirect') {
      if (pendingRedirect) state.opaque = true;
      const redirect: Redirect = { op: token.op, target: null };
      redirects.push(redirect);
      pendingRedirect = token.needsTarget ? redirect : null;
      continue;
    }
    flush();
    if (token.op !== '|') pipeline++;
  }
  flush();
  return finish('posix', state, commands, line);
}

function parseWin(line: string): CommandLine {
  const { words, opaque } = tokenizePwsh(line);
  const state: BuildState = { opaque };
  const commands = words.length > 0 ? [buildCommand(words, [], 0, 'win32', state)] : [];
  const first = words[0];
  // The command word must be a literal name or path: a quoted string is an expression.
  if (first && (!first.literal || first.assignment !== null)) state.opaque = true;
  return finish('win32', state, commands, line);
}

function finish(
  target: ShellTarget,
  state: BuildState,
  commands: SimpleCommand[],
  line: string,
): CommandLine {
  const out: CommandLine = {
    target,
    opaque: state.opaque || state.commandString === true,
    commands,
    words: lineWords(line, target),
    raw: line,
  };
  // The words after quote removal too (`r\m`, `"r"m`), so the opaque-line lookups of ask rules
  // and §5.7.4 see the program names bash sees.
  const seen = new Set(out.words);
  for (const command of expandedCommands(out)) {
    for (const word of [command.program, ...command.args]) {
      for (const w of word ? lineWords(word.text, target) : []) {
        if (!seen.has(w)) {
          seen.add(w);
          out.words.push(w);
        }
      }
    }
  }
  const only = commands.length === 1 ? commands[0] : undefined;
  if (!state.opaque && state.commandString && only?.program) {
    const all = [only.program, ...only.args];
    const plain =
      only.assignments.length === 0 &&
      only.redirects.length === 0 &&
      all.every((w) => handedOnAsWritten(w, target));
    if (plain) out.exactArgv = all.map((w) => w.text);
  }
  return out;
}

export function parseCommandLine(line: string, target: ShellTarget): CommandLine {
  if (line.length > MAX_LINE || line.includes('\0')) {
    return {
      target,
      opaque: true,
      commands: [],
      words: lineWords(line.slice(0, MAX_LINE), target),
    };
  }
  return target === 'win32' ? parseWin(line) : parsePosix(line);
}
