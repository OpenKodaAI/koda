import type { TaskRow } from '../board';
import { keyOf } from '../board';

/** Branch names of tasks and the keys that branches and pull requests carry (L17 §5.5). */

const NAME_MAX = 48;
/** How much of a pull request's body is searched. */
const BODY_MAX = 4_096;
/** A pull request that names more tasks than this belongs to none of the rest. */
export const TASKS_PER_PULL = 5;

const slug = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** The owner in front: the assignee, else the prefix the user chose for branches. */
export function ownerOf(agent: string | undefined, prefix: string): string {
  return (agent && slug(agent)) || prefix.replace(/\/+$/, '') || 'koda';
}

/** `<owner>/<key>-<slug>` in at most 48 characters. The key always survives: it is the link. */
export function branchName(task: Pick<TaskRow, 'key_n' | 'title'>, owner: string): string {
  const key = keyOf(task.key_n).toLowerCase();
  const front = owner.slice(0, NAME_MAX - key.length - 1).replace(/[-/.]+$/, '');
  const words = slug(task.title);
  const name = `${front}/${key}${words ? `-${words}` : ''}`;
  if (name.length <= NAME_MAX) return name;
  const start = front.length + 1 + key.length;
  // A word that ends exactly at the limit stays whole.
  const dash = name.lastIndexOf('-', NAME_MAX);
  return name.slice(0, Math.max(dash, start));
}

/** Task numbers in the order they appear, each once. */
export function keysIn(text: string): number[] {
  const found = [...text.matchAll(/(?<![\p{L}\p{N}_])koda-(\d{1,9})(?![\p{L}\p{N}_])/giu)];
  return [...new Set(found.map((match) => Number(match[1])))].slice(0, TASKS_PER_PULL);
}

export type FoundIn = 'branch' | 'title' | 'body';

/** Where a pull request names its tasks: the first place that names any wins. */
export function namedTasks(pull: { branch: string; title: string; body: string }) {
  const places: [FoundIn, string][] = [
    ['branch', pull.branch],
    ['title', pull.title],
    ['body', pull.body.slice(0, BODY_MAX)],
  ];
  for (const [foundIn, text] of places) {
    const keys = keysIn(text);
    if (keys.length > 0) return { foundIn, keys };
  }
  return undefined;
}
