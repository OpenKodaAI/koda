import { afterEach, expect, it } from 'vitest';
import type { Task } from '@koda/contracts/entities/tasks';
import { migratedTestDb } from '../../src/core/db/testing';
import { seededRandom } from '../../src/core/kernel';
import { boardFixture, USER } from '../../src/core/work/board/testing';

/**
 * The mock Core of the web build and the real one have to agree on what a filter means, so both run
 * here on the same tasks. The filter belongs to the renderer and is only read.
 */

interface Filters {
  states: string[];
  assignees: string[];
  priorities: string[];
  labels: string[];
  sources: string[];
}
type MatchesFilter = (
  task: Task,
  options: { filters: Filters; query: string; showClosed: boolean },
) => boolean;

// A path the type checker of the Core does not follow: the renderer has its own configuration.
const module = '../../src/renderer/src/services/mock-core/work/filter';
const { matchesFilter } = (await import(/* @vite-ignore */ `${module}.ts`)) as {
  matchesFilter: MatchesFilter;
};

const t = migratedTestDb();
afterEach(() => t.close());

const STATES = ['backlog', 'needs-you', 'planned', 'in-progress', 'in-review', 'done', 'cancelled'];
const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'];
const LABELS = ['bug', 'área', 'ui', 'big-idea'];
const SOURCES = ['koda', 'github', 'gitlab', 'linear', 'jira'];
const WORDS = ['fix', 'Área nova', 'BUTTON', 'KODA', '100%', 'a_b', 'ÇA VA'];
const QUERIES = [
  '',
  '',
  '',
  '  ',
  'fix',
  'ÁREA',
  'área',
  'button ',
  'koda-1',
  '%',
  '_',
  'idea',
  'ça',
];

it('L17 AC 19: tasks.list picks what the mock Core picks for 200 generated filters', async () => {
  const b = boardFixture(t);
  const random = seededRandom(17);
  const below = (count: number) => Math.floor(random() * count);
  const some = <T>(values: readonly T[]): T[] =>
    random() < 0.5 ? [] : values.filter(() => random() < 0.4);
  const one = <T>(values: readonly T[]): T => {
    const value = values[below(values.length)];
    if (value === undefined) throw new Error('empty');
    return value;
  };
  const agents = [b.agent('Nova'), b.agent('Ana')];
  const { value } = await b.workflow.addState({ name: 'Next', category: 'done', hue: 40 }, USER);
  const ids = value.states.map((state) => state.id);
  expect(ids).toHaveLength(STATES.length + 1);

  for (let i = 0; i < 80; i += 1) {
    const assignee = one([null, ...agents]);
    const task = await b.tasks.create(
      {
        title: `${one(WORDS)} ${one(WORDS)}`,
        stateId: one(ids),
        priority: one(PRIORITIES) as Task['priority'],
        labels: LABELS.filter(() => random() < 0.3),
        ...(assignee ? { assigneeAgentId: assignee } : {}),
      },
      USER,
    );
    // Only an import makes a task of another source, and that is not part of the board.
    const source = one(SOURCES);
    t.db.write((tx) =>
      tx.conn
        .prepare('update tasks set source = ?, external_ref = ? where id = ?')
        .run(source, source === 'koda' ? null : task.value.id, task.value.id),
    );
  }
  const all = (await b.tasks.list({ showClosed: true, limit: 500 }, USER)).items;
  expect(all).toHaveLength(80);

  let picked = 0;
  for (let i = 0; i < 200; i += 1) {
    const filters: Filters = {
      states: some(ids),
      assignees: some([...agents, 'unassigned']),
      priorities: some(PRIORITIES),
      labels: some(LABELS),
      sources: some(SOURCES),
    };
    const options = { filters, query: one(QUERIES), showClosed: random() < 0.5 };
    const expected = all.filter((task) => matchesFilter(task, options));
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await b.tasks.list(
        {
          ...options,
          filters: filters as NonNullable<Parameters<typeof b.tasks.list>[0]['filters']>,
          // Small pages, so that the cursor is part of what is compared.
          limit: 1 + below(30),
          cursor,
        },
        USER,
      );
      found.push(...page.items.map((task) => task.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    // The same tasks in the same (board) order.
    expect(found, JSON.stringify(options)).toEqual(expected.map((task) => task.id));
    if (found.length > 0 && found.length < all.length) picked += 1;
  }
  // The filters are neither empty nor void, so the comparison says something.
  expect(picked).toBeGreaterThan(80);
});
