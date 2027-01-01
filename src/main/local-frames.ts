import { protocol, session } from 'electron';
import { MAIN_TO_CORE_CALLS } from '@koda/contracts/host-bridge';
import type { CoreSupervisor } from './core-supervisor';
import { realMainClock } from './crash-history';
import { blobResponse } from './blob-protocol';
import { createFrameAccess } from './frame-access';

export async function serveLocalFrames(
  dataDir: string,
  supervisor: CoreSupervisor,
  devServerUrl?: string,
) {
  const schema = MAIN_TO_CORE_CALLS['blobs.resolve'];
  protocol.handle('koda-blob', (request) =>
    blobResponse(dataDir, request, async (input) => {
      const reply = await supervisor.callCore('blobs.resolve', input, schema.timeoutMs);
      return schema.result.parse(reply);
    }),
  );
  const access = createFrameAccess(
    {
      clock: realMainClock,
      clientForWindow: (id) => supervisor.clientForWindow(id),
      platform: process.platform,
      setProxy: (config) => session.defaultSession.setProxy(config),
      callCore: (method, params, timeout) => supervisor.callCore(method, params, timeout),
    },
    devServerUrl,
  );
  try {
    await access.start();
  } catch {
    // Do not expose either active-content scheme if the deny-by-default proxy failed.
    return undefined;
  }
  protocol.handle('koda-frame', access.serve);
  protocol.handle('koda-artifact', access.serve);
  return access;
}
