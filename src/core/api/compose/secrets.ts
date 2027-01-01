import { bridgeKeyWrapper, createSecrets, type SecretRedactor, type Secrets } from '../../secrets';
import { noHostBridge } from '../port-defaults';
import type { Kernel } from './types';

/**
 * Step 2 of the M1 breakdown §2.5 (L03 M1): the vault, the secret store, Secure Form, folder trust
 * and path grants. `redactor` is the one `compose` put in front of the Core's logger, so every
 * value the vault learns is masked in every log line, the interceptor's included (L03 §5.6).
 */
export function buildSecrets(k: Kernel, redactor: SecretRedactor): Secrets {
  const { ports } = k;
  return createSecrets({
    db: k.db,
    feed: k.feed,
    events: k.events,
    meta: k.meta,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger.child({ module: 'secrets' }),
    bridge: ports.hostBridge ?? noHostBridge,
    keyWrapper:
      ports.keyWrapper ?? (ports.hostBridge ? bridgeKeyWrapper(ports.hostBridge) : undefined),
    dataDir: k.opened.layout.root,
    homeDir: async () => (await ports.osUser.info()).homeDir,
    platform: ports.runtime.platform,
    redactor,
    safeMode: k.config.safeMode,
    onHost: k.config.hostNamespace !== undefined,
  });
}
