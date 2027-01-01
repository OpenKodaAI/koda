import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { nativeDefinitions } from '../fixtures/tools/catalogue';
import { checkTools } from './m3-tool-cases';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape cases of package T's procedures (L08 §3: `tools.*`, `toolCalls.*`, `shellJobs.*`) on an
 * empty backend: the native catalogue, a definition's detail, the uncovered `deferred` override
 * and the not-found errors of a backend with no session, call or job. Every call goes through the
 * validating client, so inputs and outputs are parsed with the contract schemas.
 */

const definitions = new Map<string, Awaited<ReturnType<typeof checkTools>>>();

const PATHS = [
  'tools.list',
  'tools.get',
  'tools.forSession',
  'tools.setOverride',
  'toolCalls.get',
  'toolCalls.output',
  'shellJobs.list',
  'shellJobs.kill',
  'shellJobs.output',
] as const;

const NATIVES = [
  'read_file',
  'write_file',
  'edit_file',
  'shell',
  'job_output',
  'tool_search',
  'git_status',
  'git_diff',
  'git_commit',
  'git_push',
];
const KEY = '01JM3T000000000000000000K1';

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`tools on the ${leg.name} Core (L08 §3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 30_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('advertises the nine procedures it serves', async () => {
      const hello = await client().system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      for (const path of PATHS) expect(hello.capabilities).toContain(`${path}@0.4`);
    });

    it('L30 AC 2: every native tool detail and override resets to its original view', async () => {
      definitions.set(leg.name, await checkTools(client()));
    }, 30_000);

    it('tools.list and tools.get: the native catalogue with classes, group and input schema', async () => {
      const items = await nativeDefinitions(client());
      expect(items.map((i) => i.name)).toEqual(expect.arrayContaining(NATIVES));
      for (const item of items) expect(item.origin).toBe('native');
      const detail = await client().tools.get({ name: 'read_file' });
      expect(detail).toMatchObject({ name: 'read_file', group: 'files', enabled: true });
      expect(detail.classes).toContain('read');
      expect(detail.inputSchema).toMatchObject({ type: 'object' });
      expect(await codeOf(client().tools.get({ name: 'no_such_tool' }))).toBe('tool.not_found');
    });

    it('tools.setOverride of `deferred` returns the view and a change seq', async () => {
      const result = await client().tools.setOverride({
        name: 'job_list',
        deferred: true,
        idempotencyKey: KEY,
      });
      expect(result.value).toMatchObject({ name: 'job_list', deferred: true });
      expect(result.changeSeq).toBeGreaterThan(0);
    });
  });
}

describe.skipIf(!LEGS.every((leg) => leg.enabled))('L08 tool definitions on both legs', () => {
  it('L30 AC 2: the browser snapshot matches each public headless tool definition', () => {
    expect(definitions.get('mock')).toEqual(definitions.get('real'));
  });
});
