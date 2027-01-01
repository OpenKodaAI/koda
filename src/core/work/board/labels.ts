import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { invalid } from './context';

/** Lowercase words joined by dashes, exactly as the board writes them (L17 §5.6). */
export function normalizeLabel(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');
}

export function requireLabel(name: string): string {
  const clean = normalizeLabel(name);
  if (!clean) throw invalid('label');
  return clean;
}

const CODE_MAX = 1_024;

/** `::labels:+a,-b`; a change too long for one entry makes several. */
export function labelCodes(added: readonly string[], removed: readonly string[]): string[] {
  const codes: string[] = [];
  let code = '';
  for (const change of [...added.map((name) => `+${name}`), ...removed.map((name) => `-${name}`)]) {
    if (code && code.length + change.length < CODE_MAX) code += `,${change}`;
    else {
      if (code) codes.push(code);
      code = `::labels:${change}`;
    }
  }
  return code ? [...codes, code] : codes;
}

/** Labels as the tracker sends them: one that has no letter or digit left is not a label here. */
export const trackerLabels = (names: readonly string[]): string[] =>
  names.map((name) => normalizeLabel(name).slice(0, 40)).filter(Boolean);

/**
 * Replaces the labels of a task and answers the history codes; none when nothing changed. With
 * `upstream` the names are the tracker's: they replace only what the tracker put there (§5.10.3).
 */
export function writeLabels(
  tx: WriteTx,
  taskId: string,
  names: readonly string[],
  origin: 'koda' | 'upstream' = 'koda',
): string[] {
  const rows = tx.conn
    .prepare('select name, origin from task_labels where task_id = ? order by position, name')
    .all(taskId) as { name: string; origin: string }[];
  const current = rows.map((row) => row.name);
  const kept =
    origin === 'upstream' ? rows.filter((row) => row.origin === 'koda').map((row) => row.name) : [];
  const next = [...new Set([...kept, ...names.map(requireLabel)])].slice(0, TASK_LIMITS.labels);
  const added = next.filter((name) => !current.includes(name));
  const removed = current.filter((name) => !next.includes(name));
  const drop = tx.conn.prepare('delete from task_labels where task_id = ? and name = ?');
  for (const name of removed) drop.run(taskId, name);
  // A label that came from the tracker keeps saying so.
  const put = tx.conn.prepare(
    `insert into task_labels (task_id, name, position, origin) values (?, ?, ?, ?)
     on conflict (task_id, name) do update set position = excluded.position`,
  );
  if (added.length + removed.length > 0)
    next.forEach((name, at) => put.run(taskId, name, at, origin));
  return labelCodes(added, removed);
}
