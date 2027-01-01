import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, openTestCore } from '../api/testing';

/**
 * The tools facade over the real router (L08 §3): `tools.*`, `toolCalls.*`, `shellJobs.*`, plus the
 * static checks of L08 AC 1 and AC 19 and L10 AC 34 over the registered catalogue.
 */

/** The L08 §5.10 natives package T registers in wave 1 (files, shell, meta). */
const WAVE_1 = {
  read_file: 'files',
  list_dir: 'files',
  search_files: 'files',
  write_file: 'files',
  edit_file: 'files',
  move_path: 'files',
  delete_path: 'files',
  read_tool_output: 'files',
  shell: 'shell',
  job_output: 'shell',
  job_kill: 'shell',
  job_list: 'shell',
  tool_search: 'meta',
} as const;

const SES = 'ses_01J0000000000000000000000A';
const STP = 'stp_01J0000000000000000000000A';
const SHJ = 'shj_01J0000000000000000000000A';

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core);
});
afterEach(() => t.close());

async function failure(call: () => Promise<unknown>) {
  try {
    await call();
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

describe('tools facade', () => {
  it('L08 AC 1: every wave-1 native is registered at boot with a schema, classes and group', async () => {
    const items: Awaited<ReturnType<typeof client.tools.list>>['items'] = [];
    for (let cursor: string | null | undefined; cursor !== null;) {
      const page = await client.tools.list({ limit: 100, ...(cursor ? { cursor } : {}) });
      items.push(...page.items);
      cursor = page.nextCursor;
    }
    const byName = new Map(items.map((item) => [item.name, item]));
    for (const [name, group] of Object.entries(WAVE_1)) {
      const view = byName.get(name);
      expect(view, name).toBeDefined();
      expect(view?.group).toBe(group);
      expect(view?.origin).toBe('native');
      // §5.10: `tool_search` is inert (no class); every other native declares at least one.
      if (name !== 'tool_search') expect(view?.classes.length, name).toBeGreaterThan(0);
      const detail = await client.tools.get({ name });
      expect(detail.inputSchema).toMatchObject({ type: 'object' });
    }
    expect(items.filter((i) => i.origin === 'native').map((i) => i.name)).toEqual(
      expect.arrayContaining(Object.keys(WAVE_1)),
    );
  });

  it('pages tools.list with an opaque cursor and filters by query', async () => {
    const first = await client.tools.list({ limit: 5 });
    expect(first.items).toHaveLength(5);
    expect(first.nextCursor).not.toBeNull();
    const second = await client.tools.list({ limit: 5, cursor: first.nextCursor ?? '' });
    expect(second.items.map((i) => i.name)).not.toContain(first.items[0]?.name);
    const found = await client.tools.list({ query: 'job', limit: 50 });
    expect(found.items.map((i) => i.name)).toEqual(
      expect.arrayContaining(['job_output', 'job_kill', 'job_list']),
    );
  });

  it('answers the catalogued not-found codes', async () => {
    expect((await failure(() => client.tools.get({ name: 'no_such_tool' }))).code).toBe(
      'tool.not_found',
    );
    expect((await failure(() => client.tools.forSession({ sessionId: SES }))).code).toBe(
      'session.not_found',
    );
    expect((await failure(() => client.toolCalls.get({ stepId: STP }))).code).toBe(
      'tool.call_not_found',
    );
    expect((await failure(() => client.toolCalls.output({ stepId: STP }))).code).toBe(
      'tool.call_not_found',
    );
    expect((await failure(() => client.shellJobs.kill({ jobId: SHJ }))).code).toBe(
      'tool.job_not_found',
    );
    const opened = async () => (await client.shellJobs.output({ jobId: SHJ })).next();
    expect((await failure(opened)).code).toBe('tool.job_not_found');
    expect(await client.shellJobs.list({ sessionId: SES })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('L08 §3.2: setOverride of the uncovered `deferred` column returns the view and a changeSeq', async () => {
    const result = await client.tools.setOverride({ name: 'job_list', deferred: true });
    expect(result.value).toMatchObject({ name: 'job_list', deferred: true });
    expect(result.changeSeq).toBeGreaterThan(0);
    expect((await client.tools.get({ name: 'job_list' })).deferred).toBe(true);
  });
});

/** Source files of the registered tools (the executors and everything they call). */
function toolSources(dir = join(import.meta.dirname)): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    // `testing/` holds the test-only fakes and seeding, never registered.
    if (statSync(path).isDirectory()) {
      if (entry !== 'testing') out.push(...toolSources(path));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) out.push(path);
  }
  return out;
}

const FORBIDDEN_TABLES = [
  'guardrail_rules',
  'guardrail_state',
  'guardrail_narrowings',
  'guardrail_first_use',
  'guardrail_recipients',
  'egress_hosts',
  'budgets',
  'budget_state',
  'run_budget_extensions',
  'unsandboxed_targets',
  'agents',
  'agent_instruction_versions',
  'settings',
];

describe('static catalogue checks', () => {
  it('L08 AC 19: no registered tool writes permissions, mode, grants, rules, egress or budgets', () => {
    const writes =
      /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/gi;
    const hits: string[] = [];
    for (const file of toolSources()) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(writes)) {
        const table = match[1]?.toLowerCase() ?? '';
        if (FORBIDDEN_TABLES.includes(table)) hits.push(`${file}: ${table}`);
      }
      // No tool reaches the settings writer either (mode, egress and budgets live there).
      if (/settings\.(set|patch|update)\(/.test(text)) hits.push(`${file}: settings write`);
    }
    expect(hits).toEqual([]);
  });

  it('L10 AC 34 (static part): the catalogue has no instruction-writing tool', async () => {
    const { items } = await client.tools.list({ limit: 100 });
    expect(items.map((i) => i.name).filter((n) => /instruction/.test(n))).toEqual([]);
    for (const file of toolSources()) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/agent_instruction_versions/);
    }
  });
});
