import {
  isOpenableExternalUrl,
  type ExternalUrlSource,
} from '@koda/contracts/security/external-url';
import { KodaError } from '../kernel';
import type { SecretsHostBridge } from './ports';

/**
 * The Core side of the external-URL allow-list (L03 §5.12, R93): a URL is checked here before main
 * is asked to open it, and main checks it again. A refused URL fails `net.blocked_scheme` and main
 * receives no call.
 */
export function createExternalOpener(bridge: SecretsHostBridge) {
  return async (url: string, source: ExternalUrlSource): Promise<void> => {
    if (!isOpenableExternalUrl(url, source)) {
      throw new KodaError('net.blocked_scheme', { params: { source } });
    }
    await bridge.call('os.openExternal', { url, source });
  };
}
