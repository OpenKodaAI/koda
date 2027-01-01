import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient } from '../client';
import { openTestCore } from '../testing';

/** `toolInputs.answer` (L08 §3.2) is served by package U's agent inputs. */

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

describe('toolInputs.answer', () => {
  it('is advertised and answers tool.input_not_pending for a request that is not pending', async () => {
    const { hello } = await client.system.boot({});
    expect(hello.capabilities.some((c) => c.startsWith('toolInputs.answer@'))).toBe(true);
    expect(
      await code(() =>
        client.toolInputs.answer({ requestId: 'dec_01J0000000000000000000000A', optionId: 'a' }),
      ),
    ).toBe('tool.input_not_pending');
  });

  it('refuses input with both or neither of optionId and values', async () => {
    const requestId = 'frm_01J0000000000000000000000A';
    expect(await code(() => client.toolInputs.answer({ requestId }))).toBe('rpc.invalid_input');
    expect(
      await code(() => client.toolInputs.answer({ requestId, optionId: 'a', values: { a: 'b' } })),
    ).toBe('rpc.invalid_input');
  });
});
