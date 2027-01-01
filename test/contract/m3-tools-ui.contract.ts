import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape cases of package U's `toolInputs.answer` (L08 §3.2; M3 team brief rule 9) on an empty
 * backend: it is advertised, and a request that is not pending answers `tool.input_not_pending`.
 * Every call goes through the validating client, which parses inputs and outputs with the contract
 * (input with both or neither of `optionId` and `values` is refused there; the Core's own refusal
 * is `src/core/api/routes/tool-inputs.test.ts`).
 */

const PATH = 'toolInputs.answer';
const DEC = 'dec_01JM0CK000000000000000000A';
const FRM = 'frm_01JM0CK000000000000000000A';

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`toolInputs.answer on the ${leg.name} Core (L08 §3.2)`, () => {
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

    it('advertises toolInputs.answer', async () => {
      const hello = await client().system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      expect(hello.capabilities).toContain(`${PATH}@0.4`);
    });

    it('answers tool.input_not_pending for a decision or form that is not pending', async () => {
      expect(await codeOf(client().toolInputs.answer({ requestId: DEC, optionId: 'a' }))).toBe(
        'tool.input_not_pending',
      );
      expect(
        await codeOf(client().toolInputs.answer({ requestId: FRM, values: { city: 'Lisbon' } })),
      ).toBe('tool.input_not_pending');
    });
  });
}
