import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/message-port';
import type { MessagePortMain } from 'electron';
import type { KodaClient } from '@koda/contracts/rpc';

/** What `kodaTestRpc` answers to the harness: a value, or the error's code. */
export type TestRpcOutcome = { ok: true; value: unknown } | { ok: false; code: string };

/** A port to the Core as a window gets one (principal `local-desktop`). */
export type HarnessPortSource = (deliver: (port: MessagePortMain) => void) => void;

/** The procedure at `path` (`providers.test`) of `client`, or undefined. */
function procedureAt(client: KodaClient, path: string): ((input: unknown) => unknown) | undefined {
  let target: unknown = client;
  for (const part of path.split('.')) {
    if ((typeof target !== 'object' && typeof target !== 'function') || target === null)
      return undefined;
    target = (target as Record<string, unknown>)[part];
  }
  return typeof target === 'function' ? (target as (input: unknown) => unknown) : undefined;
}

/**
 * Test builds only (`__KODA_TEST_HOOKS__`): `globalThis.kodaTestRpc(path, input)` for the Electron
 * smoke tests (`electronApp.evaluate`), so a case can drive procedures no screen calls yet through
 * a real window-type port. Never exposed to the renderer, and absent from release builds.
 */
export function exposeTestRpc(
  source: HarnessPortSource,
  enabled = __KODA_TEST_HOOKS__,
  /** The supervisor's Core epoch: a restarted Core gets a new port (crash tests, L06 §6.1). */
  epoch: () => number = () => 0,
): void {
  if (!enabled) return;
  let client: Promise<KodaClient> | undefined;
  let clientEpoch = epoch();
  const connect = () =>
    new Promise<KodaClient>((resolve) => {
      source((port) => {
        port.start();
        resolve(createORPCClient(new RPCLink({ port })));
      });
    });
  const call = async (path: string, input: unknown): Promise<TestRpcOutcome> => {
    if (epoch() !== clientEpoch) {
      clientEpoch = epoch();
      client = undefined;
    }
    client ??= connect();
    const procedure = procedureAt(await client, path);
    if (!procedure) return { ok: false, code: 'rpc.not_found' };
    try {
      return { ok: true, value: await procedure(input) };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      return { ok: false, code: typeof code === 'string' ? code : 'unknown' };
    }
  };
  (globalThis as { kodaTestRpc?: typeof call }).kodaTestRpc = call;
}
