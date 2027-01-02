import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { KodaError } from '../../kernel';
import { canonicalRow } from '../../secrets';
import type { AgentCoveredWrites } from '../../agents';
import type { WriteTx } from '../../db';
import { entryOf, type CoveredSigning, type Row } from './covered';
import type { Kernel } from './types';

/** `agents.extra_dirs` as M reads it (`[{ path, access }]`); anything malformed grants nothing. */
function coveredDirs(
  covered: Record<string, string | number | null> | null,
): { path: string; access: 'read' | 'write' }[] {
  const raw = covered?.extra_dirs;
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((d: unknown) => {
      const { path, access } = (d ?? {}) as { path?: unknown; access?: unknown };
      return typeof path === 'string' && (access === 'read' || access === 'write')
        ? [{ path, access }]
        : [];
    });
  } catch {
    return [];
  }
}

export function recoveryDir(k: Pick<Kernel, 'ports'>, id: string) {
  const root = k.ports?.osUser.homeDir ?? homedir();
  return join(root, 'Koda', 'agents', 'recovered-' + createHash('sha256').update(id).digest('hex'));
}

export function agentStorage(k: Kernel, id: string, row: Row | undefined | null) {
  const dir = row?.output_dir;
  return {
    outputDir: typeof dir === 'string' && isAbsolute(dir) ? dir : recoveryDir(k, id),
    restrictToOutputDir: row?.restrict_to_output_dir !== 0,
    extraDirs: coveredDirs(row ?? null),
  };
}

/**
 * A new agent is inserted before the asynchronous vault ticket arrives. Until it is signed the row
 * holds only what an unsigned row may hold, so a Core that ends in between, or a main that does not
 * answer, leaves a strict agent and never a report of tampering (R5840). The ticket is bound to the
 * insert transaction to avoid certifying a concurrent replacement.
 */
export function agentVerification(
  k: Kernel,
  signing: CoveredSigning,
): Pick<AgentCoveredWrites, 'storage' | 'inserted' | 'assertVerified' | 'signNew' | 'defaultDir'> {
  const entry = entryOf(signing.registry, 'agents');
  const pending = new Map<string, { wanted: Row; bytes: ReturnType<typeof canonicalRow> }>();
  function stored(id: string) {
    const row = signing.stored('agents', id);
    if (!row) throw new KodaError('db.conflict');
    return row;
  }
  const snapshot = (id: string) => canonicalRow(entry, stored(id));
  function put(tx: WriteTx, id: string, values: Row) {
    const columns = Object.keys(values);
    if (columns.length === 0) return;
    tx.conn
      .prepare(`update agents set ${columns.map((c) => `${c} = @${c}`).join(', ')} where id = @id`)
      .run({ ...values, id });
  }
  return {
    defaultDir: (id) => recoveryDir(k, id),
    storage: (id) => agentStorage(k, id, signing.effective('agents', id)),
    inserted(tx, id) {
      if (!signing.unlocked()) return;
      const found = stored(id);
      const safe = entry.sanitize(found).row ?? found;
      const held = entry.columns.filter((c) => (safe[c] ?? null) !== (found[c] ?? null));
      const pick = (row: Row): Row => Object.fromEntries(held.map((c) => [c, row[c] ?? null]));
      put(tx, id, pick(safe));
      const bytes = snapshot(id);
      tx.afterCommit(() => pending.set(id, { wanted: pick(found), bytes }));
    },
    assertVerified(id) {
      if (signing.verifyStored('agents', id)) return;
      signing.effective('agents', id);
      throw new KodaError('db.conflict');
    },
    signNew(tx, id, ticket) {
      const expected = pending.get(id);
      pending.delete(id);
      if (!expected?.bytes.equals(snapshot(id))) throw new KodaError('db.conflict');
      put(tx, id, expected.wanted);
      signing.signStored(tx, 'agents', id, ticket);
    },
  };
}
