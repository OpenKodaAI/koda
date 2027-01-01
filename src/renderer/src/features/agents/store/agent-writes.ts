import { agentPatch, runCommand, type AgentView, type CoreAgent } from '@/services';

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

const storageSettings = (storage: AgentView['storage']) => ({
  limitBytes: storage.limitBytes,
  outputDir: storage.outputDir,
  restrictToOutputDir: storage.restrictToOutputDir,
  extraDirs: storage.extraDirs,
});

/** Keys of the view whose value differs between `base` and `next`. */
export function viewChanges(base: AgentView, next: AgentView): string[] {
  const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
  return [...keys].filter(
    (key) => !same(base[key as keyof AgentView], next[key as keyof AgentView]),
  );
}

/** The newest `rev` this window's own saves got back, per agent. */
const ownRevs = new Map<string, number>();
/** Saves of one agent run one after the other, so quick edits never trip over their own `rev`. */
const chains = new Map<string, Promise<unknown>>();

/** Tests only: forget the chains and revs (each test starts a fresh Core). */
export function resetAgentWrites(): void {
  ownRevs.clear();
  chains.clear();
}

function inTurn(
  coreId: string,
  rev: number,
  send: (rev: number) => Promise<CoreAgent | undefined>,
): Promise<CoreAgent | undefined> {
  const previous = chains.get(coreId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => send(Math.max(rev, ownRevs.get(coreId) ?? 0)))
    .then((saved) => {
      if (saved) ownRevs.set(coreId, saved.rev);
      return saved;
    });
  chains.set(coreId, next);
  return next;
}

/**
 * Saves an edit of an agent (L30 §5.9 rows 4, 7, 8): the keys the Core owns go to
 * `agents.update` with the `rev` the edit started from.
 * Resolves the Core's new agent, or undefined when nothing the Core owns changed. Rejects with
 * the command's `KodaError` (`db.conflict` when someone else saved first); `conflictNotice: false`
 * when the caller shows the conflict itself (the editor's save bar), so only one notice shows; the
 * same for the codes in `handled`.
 */
export async function saveAgentEdit(
  next: AgentView,
  changed: readonly string[],
  rev: number,
  base?: AgentView,
  notices: { conflictNotice?: boolean; handled?: readonly string[] } = {},
): Promise<CoreAgent | undefined> {
  const keys = changed.filter(
    (key) =>
      key !== 'storage' ||
      !base ||
      !same(storageSettings(base.storage), storageSettings(next.storage)),
  );
  const patch = agentPatch(next, keys);
  if (Object.keys(patch).length === 0) return undefined;
  return inTurn(next.coreId, rev, (current) =>
    runCommand('agents.update', { id: next.coreId, rev: current, patch }, notices),
  );
}

/** An edit that applies at once (home panel switches, skills, files): the diff is saved. */
export function applyAgentEdit(base: AgentView, next: AgentView): Promise<CoreAgent | undefined> {
  return saveAgentEdit(next, viewChanges(base, next), base.rev, base);
}
