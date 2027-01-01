import { programBase } from './command';
import { READ_ONLY_PROGRAMS } from './readonly';
import type { CommandLine, ShellTarget, SimpleCommand } from './types';

/**
 * Package publish commands (L09 §5.7.4): they add class `publish`, so `canPublish = false` denies
 * them (§5.2 step 6). A publisher counts wherever it stands in the line, because an unknown program
 * may run its arguments (`corepack pnpm publish`, `python3 -m twine upload x`).
 */

/** Each publisher with its commands. `least`: the letters its command parser takes for the first. */
const PUBLISHERS: Readonly<Record<string, { verbs: readonly string[]; least?: number }>> = {
  npm: { verbs: ['publish'], least: 2 },
  pnpm: { verbs: ['publish'] },
  yarn: { verbs: ['publish'] },
  bun: { verbs: ['publish'] },
  deno: { verbs: ['publish'] },
  jsr: { verbs: ['publish'] },
  lerna: { verbs: ['publish'] },
  vsce: { verbs: ['publish'] },
  ovsx: { verbs: ['publish'] },
  cargo: { verbs: ['publish'] },
  uv: { verbs: ['publish'] },
  poetry: { verbs: ['publish'] },
  hatch: { verbs: ['publish'] },
  flit: { verbs: ['publish'] },
  pdm: { verbs: ['publish'] },
  maturin: { verbs: ['publish', 'upload'] },
  twine: { verbs: ['upload'] },
  gem: { verbs: ['push'], least: 2 },
  nuget: { verbs: ['push'] },
};
/** Cmdlets that publish whatever follows. */
const CMDLETS = new Set(['publish-module', 'publish-script', 'publish-psresource']);

/** `npm@10`, `npm-cli.js`, `pnpm.cjs`, `-mtwine` and `twine.__main__` name the same programs. */
export const publisherName = (text: string, target: ShellTarget) =>
  programBase(text, target)
    .toLowerCase()
    .replace(/^-m(?=[a-z])/, '')
    .replace(/(?<=.)@.*$/, '')
    .replace(/(-cli)?\.[cm]?js$/, '')
    .replace(/\.__main__$/, '');

const isVerb = (name: string, text: string) => {
  const known = Object.hasOwn(PUBLISHERS, name) ? PUBLISHERS[name] : undefined;
  const said = text.toLowerCase();
  return !!known?.verbs.some(
    (verb) => said === verb || (known.least && said.length >= known.least && verb.startsWith(said)),
  );
};

/**
 * Where the command of a program may be: its first operand. A word after an option may be the value
 * of the option, so the one behind it counts too.
 */
function commandPlaces(args: readonly string[]): number[] {
  const places: number[] = [];
  for (const [k, text] of args.entries()) {
    if (text.startsWith('-')) continue;
    places.push(k);
    const before = args[k - 1];
    if (!before?.startsWith('-') || before.includes('=')) break;
  }
  return places;
}

const saysVerb = (name: string, args: readonly string[]) =>
  commandPlaces(args).some((k) => isVerb(name, args[k] ?? ''));

/** Do the words begin with this command and its parts: `release create` of `gh`? */
export function says([first, ...rest]: readonly string[], args: readonly string[]): boolean {
  if (first === undefined) return true;
  return commandPlaces(args).some((k) => args[k] === first && says(rest, args.slice(k + 1)));
}

export function publishes(command: SimpleCommand, target: ShellTarget): boolean {
  const words = [command.program, ...command.args].map((word) => word?.text ?? '');
  // A reader does not run its operands: `grep npm publish`, `echo npm publish`.
  const reads = target === 'posix' && READ_ONLY_PROGRAMS.has(command.base ?? '');
  return words.slice(0, reads ? 1 : undefined).some((text, k) => {
    const name = publisherName(text, target);
    return CMDLETS.has(name) || saysVerb(name, words.slice(k + 1));
  });
}

/** An opaque line that names a publisher and its command among its words. */
export function mentionsPublish({ words }: CommandLine): boolean {
  const has = (word: string) => words.includes(word);
  return (
    [...CMDLETS].some(has) ||
    Object.entries(PUBLISHERS).some(([name, { verbs }]) => has(name) && verbs.some(has))
  );
}
