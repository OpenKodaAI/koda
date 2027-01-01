import type { HostDetailView } from '@/services';
import { draftOf, toPatch, type EnvRow, type HostDraft, type HostPatch } from './draft';

/**
 * What one person changed in the dialog of a stored host. Another window can save the same host in
 * the meantime, so a save sends these fields and no others (R5447).
 */
export type HostEdits = Partial<HostDraft>;
type Field = keyof HostDraft;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fieldsOf = (value: HostEdits) => Object.keys(value) as Field[];

/** A field of the form that gets the value it already has is not an edit. */
export function addEdits(shown: HostDraft, edits: HostEdits, patch: HostEdits): HostEdits {
  const changed = fieldsOf(patch).filter((field) => !same(patch[field], shown[field]));
  return { ...edits, ...Object.fromEntries(changed.map((field) => [field, patch[field]])) };
}

const byName = (rows: readonly EnvRow[]) => new Map(rows.map((row) => [row.key.trim(), row]));

/** The names whose row is another one in `now`, one that is new and one that is gone included. */
function changedNames(from: readonly EnvRow[], now: readonly EnvRow[]): string[] {
  const [before, after] = [byName(from), byName(now)];
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => {
    const [a, b] = [before.get(name), after.get(name)];
    return a?.value !== b?.value || a?.secret !== b?.secret;
  });
}

/** The list of a host is one field of the contract: the rows of this person over the newest ones. */
function mergeEnv(
  start: readonly EnvRow[],
  mine: readonly EnvRow[],
  newest: readonly EnvRow[],
): EnvRow[] {
  const rows = byName(newest);
  const own = byName(mine);
  for (const name of changedNames(start, mine)) {
    const row = own.get(name);
    if (row) rows.set(name, row);
    else rows.delete(name);
  }
  return [...rows.values()];
}

/** The patch of a save: what this person changed and `newest` does not have yet. */
export function patchOf(
  start: HostDraft,
  edits: HostEdits,
  newest: HostDetailView,
  secretFormId?: `sfm_${string}`,
): HostPatch {
  const stored = draftOf(newest);
  const env = edits.env && mergeEnv(start.env, edits.env, stored.env);
  const before = toPatch(stored);
  const after = toPatch({ ...stored, ...edits, ...(env ? { env } : {}) }, secretFormId);
  const patch = Object.entries(after).filter(([field, value]) =>
    // A secret that is typed again looks the same in the list. Without the list nothing takes it.
    field === 'env'
      ? env !== undefined && changedNames(stored.env, env).length > 0
      : !same(before[field as keyof typeof before], value),
  );
  return Object.fromEntries(patch);
}

/** What another window did to the host since the form was opened. */
export interface Elsewhere {
  /** This person changed it too, to something else. */
  both: Field[];
  /** Only the other window changed it, so it stays. */
  theirs: Field[];
  bothEnv: string[];
  theirsEnv: string[];
}

export function elsewhere(start: HostDraft, edits: HostEdits, now: HostDraft): Elsewhere {
  const moved = fieldsOf(now).filter((field) => field !== 'env' && !same(start[field], now[field]));
  const both = moved.filter((field) => field in edits && !same(edits[field], now[field]));
  const env = changedNames(start.env, now.env);
  const own = new Set(edits.env ? changedNames(start.env, edits.env) : []);
  const apart = new Set(edits.env ? changedNames(edits.env, now.env) : []);
  const bothEnv = env.filter((name) => own.has(name) && apart.has(name));
  return {
    both,
    theirs: moved.filter((field) => !both.includes(field)),
    bothEnv,
    theirsEnv: env.filter((name) => !bothEnv.includes(name)),
  };
}
