import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient } from '../client';
import { openTestCore } from '../testing';

/** Package G's procedures on a real test Core (L09 §3.1–§3.2). */

const AGT = 'agt_01J0000000000000000000000A';
const SES = 'ses_01J0000000000000000000000A';
const RUL = 'rul_01J0000000000000000000000A';

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core);
});
afterEach(() => t.close());

async function code(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (error) {
    return toKodaError(error).code;
  }
  return 'ok';
}

describe('guardrails policy routes', () => {
  it('advertises the procedures G serves', async () => {
    const { hello } = await client.system.boot({});
    const advertised = hello.capabilities.map((c) => c.slice(0, c.lastIndexOf('@')));
    expect(advertised).toEqual(expect.arrayContaining(['guardrails.rules', 'guardrails.explain']));
  });

  it('lists rules, the seeded egress defaults and an empty audit', async () => {
    expect(await client.guardrails.rules({})).toEqual({ items: [], nextCursor: null });
    const egress = await client.guardrails.egress({});
    expect(egress.items.map((h) => h.host)).toEqual(
      expect.arrayContaining(['pypi.org', 'proxy.golang.org']),
    );
    expect(egress.items.every((h) => h.source === 'default')).toBe(true);
    expect(await client.guardrails.audit({ agentId: AGT })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('answers the catalogued errors', async () => {
    expect(await code(() => client.guardrails.enforcement({ agentId: AGT }))).toBe(
      'agent.not_found',
    );
    expect(
      await code(() =>
        client.guardrails.explain({ sessionId: SES, toolName: 'read_file', args: {} }),
      ),
    ).toBe('session.not_found');
    expect(
      await code(() =>
        client.guardrails.createRule({
          rule: { effect: 'allow', matcher: { kind: 'host', host: '*' } },
          idempotencyKey: '01J00000000000000000000001',
        }),
      ),
    ).toBe('rule.too_broad');
    expect(
      await code(() =>
        client.guardrails.deleteRule({ ruleId: RUL, idempotencyKey: '01J00000000000000000000002' }),
      ),
    ).toBe('rpc.not_found');
    expect(
      await code(() =>
        client.guardrails.addEgressHost({
          host: 'not a host',
          class: 'fetch-only',
          scope: 'global',
          idempotencyKey: '01J00000000000000000000003',
        }),
      ),
    ).toBe('egress.invalid_host');
    expect(await code(() => client.guardrails.rules({ cursor: 'bad' }))).toBe('rpc.invalid_input');
  });

  it('removes an egress host and clears a file mark', async () => {
    const removed = await client.guardrails.removeEgressHost({
      host: 'pypi.org',
      class: 'fetch-only',
      scope: 'global',
      idempotencyKey: '01J00000000000000000000004',
    });
    expect(removed.value).toEqual({ ok: true });
    const egress = await client.guardrails.egress({});
    expect(egress.items.map((h) => h.host)).not.toContain('pypi.org');
    const cleared = await client.guardrails.clearFileTaint({
      path: '/tmp/x',
      idempotencyKey: '01J00000000000000000000005',
    });
    expect(cleared.value).toEqual({ ok: true });
  });
});
