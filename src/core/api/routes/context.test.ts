import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient } from '../client';
import { openTestCore } from '../testing';

/** `chat.slashCommands` (L07 §3.1) through the composed Core, the router and the interceptor. */

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core);
});
afterEach(() => t.close());

describe('chat.slashCommands over RPC', () => {
  it('is served and advertised', async () => {
    const { hello } = await client.system.boot({});
    expect(hello.capabilities).toContain('chat.slashCommands@0.4');
  });

  it('fails conversation.not_found for a conversation the engine does not hold', async () => {
    try {
      await client.chat.slashCommands({ conversationId: 'cnv_01J0000000000000000000000A' });
      expect.unreachable();
    } catch (error) {
      expect(toKodaError(error).code).toBe('conversation.not_found');
    }
  });

  it('lists the commands of a conversation served by an injected facade', async () => {
    t.close();
    t = openTestCore({}, undefined, {
      facades: {
        context: {
          slashCommands: () => [{ id: 'clear', name: '/clear', description: 'chat.slash.clear' }],
        },
      },
    });
    client = createInProcessClient(t.core);
    expect(
      await client.chat.slashCommands({ conversationId: 'cnv_01J0000000000000000000000A' }),
    ).toEqual([{ id: 'clear', name: '/clear', description: 'chat.slash.clear' }]);
  });
});
