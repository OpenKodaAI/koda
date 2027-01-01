import { createORPCClient } from '@orpc/client';
import { RPCLink, type SupportedMessagePort } from '@orpc/client/message-port';
import type { KodaClient } from '@koda/contracts/rpc';
import type { MainClock } from './crash-history';

/** How long the quit gate waits for `settings.all` before using the default. */
export const SETTINGS_READ_TIMEOUT_MS = 2_000;

/**
 * main's bridge-internal `system` client (L01 §3.6, §5.9): it may call only `feed.changes` and
 * `settings.all`. A fresh port arrives on every Core `ready`; `undefined` while the Core is gone.
 */
export function createSystemClient(
  clock: MainClock,
  /** Each client, with a signal for the moment in which its Core is gone. */
  follow?: (client: KodaClient, signal: AbortSignal) => void,
) {
  let client: KodaClient | undefined;
  let gone: AbortController | undefined;
  return {
    setPort(port: SupportedMessagePort | undefined): void {
      gone?.abort();
      gone = undefined;
      if (!port) {
        client = undefined;
        return;
      }
      (port as { start?: () => void }).start?.();
      client = createORPCClient(new RPCLink({ port }));
      gone = new AbortController();
      follow?.(client, gone.signal);
    },
    /** The `confirmClose` setting; `true` (its default) when it cannot be read in time. */
    async confirmClose(): Promise<boolean> {
      const current = client;
      if (!current) return true;
      let cancel: () => void = () => undefined;
      const timeout = new Promise<undefined>((resolve) => {
        cancel = clock.setTimer(SETTINGS_READ_TIMEOUT_MS, () => resolve(undefined));
      });
      try {
        const all = await Promise.race([current.settings.all({}), timeout]);
        const value: unknown = all?.workspace.confirmClose;
        return typeof value === 'boolean' ? value : true;
      } catch {
        return true;
      } finally {
        cancel();
      }
    },
  };
}
