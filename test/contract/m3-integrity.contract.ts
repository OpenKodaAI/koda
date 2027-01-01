import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape cases of package M's integrity surface (L09 §3.2, §5.19; L03 §5.14 item 4) on a fresh
 * backend: `guardrails.reviewIntegrity` answers `guardrails.state`, whose `integrity` has exactly
 * `reviewPending`, `resets` and `anchorUnconfirmed` (L09 AC 69). A fresh install has nothing to
 * review. A backend whose vault is not unlocked refuses with `vault.locked` (the contract's only
 * listed error), and a principal other than the desktop with `rpc.forbidden`. Every call goes
 * through the validating client.
 */

const KEY = '01JM0CK00000000000000000M1';
const PATH = 'guardrails.reviewIntegrity';
const REFUSALS = ['vault.locked', 'rpc.forbidden'];

async function outcome<T>(call: Promise<T>): Promise<{ ok: T } | { code: string }> {
  try {
    return { ok: await call };
  } catch (error) {
    return { code: (error as { code?: string }).code ?? 'unknown' };
  }
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`integrity surface on the ${leg.name} Core (L09 §5.19)`, () => {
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

    it('advertises guardrails.reviewIntegrity', async () => {
      const hello = await client().system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      expect(hello.capabilities.some((c) => c.startsWith(`${PATH}@`))).toBe(true);
    });

    it('L09 AC 69: reviewIntegrity { reviewed } on a fresh install answers the state with nothing to review, or a listed refusal', async () => {
      const result = await outcome(
        client().guardrails.reviewIntegrity({ reviewed: true, idempotencyKey: KEY }),
      );
      if ('code' in result) {
        expect(REFUSALS).toContain(result.code);
        return;
      }
      const { value, changeSeq } = result.ok;
      expect(typeof changeSeq).toBe('number');
      expect(Object.keys(value.integrity).sort()).toEqual([
        'anchorUnconfirmed',
        'resets',
        'reviewPending',
      ]);
      expect(value.integrity).toEqual({
        reviewPending: false,
        resets: [],
        anchorUnconfirmed: null,
      });
      expect(value.killSwitch.engaged).toBe(false);
    });

    it('L03 AC 50: reviewIntegrity { confirmAnchor } with a confirmed anchor changes nothing, or is a listed refusal', async () => {
      const result = await outcome(client().guardrails.reviewIntegrity({ confirmAnchor: true }));
      if ('code' in result) {
        expect(REFUSALS).toContain(result.code);
        return;
      }
      expect(result.ok.value.integrity.anchorUnconfirmed).toBeNull();
    });
  });
}
