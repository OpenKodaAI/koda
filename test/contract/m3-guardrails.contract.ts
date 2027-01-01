import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkPolicy } from './m3-policy';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape cases of package G's `guardrails.*` procedures (L09 §3.1–§3.2) on an onboarded backend: the
 * empty rule list, the seeded egress defaults, an empty audit page and the catalogued errors.
 * Every call goes through the validating client, so inputs and outputs are parsed with the
 * contract schemas.
 */

const AGT = 'agt_01JM0CK0000000000000000099';
const SES = 'ses_01JM0CK0000000000000000099';
const RUL = 'rul_01JM0CK0000000000000000099';
const KEY = (n: number) => `01JM0CK00000000000000000G${n}`;

const PATHS = [
  'guardrails.rules',
  'guardrails.egress',
  'guardrails.enforcement',
  'guardrails.explain',
  'guardrails.audit',
  'guardrails.createRule',
  'guardrails.updateRule',
  'guardrails.deleteRule',
  'guardrails.confirmRule',
  'guardrails.addEgressHost',
  'guardrails.removeEgressHost',
  'guardrails.clearFileTaint',
] as const;

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`guardrails policy on the ${leg.name} Core (L09 §3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    beforeAll(async () => {
      backend = await leg.factory('team');
    }, 30_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L30 AC 2: rules, egress and budgets survive a round trip through the client', async () => {
      await checkPolicy(client());
    }, 30_000);

    it('advertises the procedures it serves', async () => {
      const hello = await client().system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      for (const path of PATHS) expect(hello.capabilities).toContain(`${path}@0.4`);
    });

    it('lists rules, egress hosts and the audit as pages', async () => {
      const rules = await client().guardrails.rules({});
      expect(rules.nextCursor).toBeNull();
      const egress = await client().guardrails.egress({ scope: 'global' });
      expect(egress.items.map((h) => h.host)).toEqual(
        expect.arrayContaining(['pypi.org', 'github.com']),
      );
      const audit = await client().guardrails.audit({ agentId: AGT });
      expect(audit.items).toEqual([]);
    });

    it('answers the catalogued errors', async () => {
      expect(await codeOf(client().guardrails.enforcement({ agentId: AGT }))).toBe(
        'agent.not_found',
      );
      expect(
        await codeOf(
          client().guardrails.explain({ sessionId: SES, toolName: 'read_file', args: {} }),
        ),
      ).toBe('session.not_found');
      expect(
        await codeOf(
          client().guardrails.createRule({
            rule: { effect: 'allow', matcher: { kind: 'path', glob: '~/**', access: 'read' } },
            idempotencyKey: KEY(1),
          }),
        ),
      ).toBe('rule.too_broad');
    });

    it('rejects unknown rules and malformed hosts', async () => {
      expect(
        await codeOf(client().guardrails.deleteRule({ ruleId: RUL, idempotencyKey: KEY(2) })),
      ).toBe('rpc.not_found');
      expect(
        await codeOf(
          client().guardrails.confirmRule({ ruleId: RUL, accept: true, idempotencyKey: KEY(3) }),
        ),
      ).toBe('rpc.not_found');
      expect(
        await codeOf(
          client().guardrails.addEgressHost({
            host: 'not a host',
            class: 'fetch-only',
            scope: 'global',
            idempotencyKey: KEY(4),
          }),
        ),
      ).toBe('egress.invalid_host');
    });

    it('clears a file mark', async () => {
      const result = await client().guardrails.clearFileTaint({
        path: '/tmp/koda-contract-file',
        idempotencyKey: KEY(5),
      });
      expect(result.value).toEqual({ ok: true });
    });
  });
}
