import { expect, it, onTestFinished } from 'vitest';
import { createInProcessClient, openTestCore } from '../testing';
import { toKodaError } from '@koda/contracts/errors';

it('L15 AC 18: a paired device with read alone cannot reach app dispatch or submit forms', async () => {
  const t = openTestCore({}, undefined, { guards: { scopes: { scopesOf: () => ['read'] } } });
  onTestFinished(() => t.close());
  const device = createInProcessClient(t.core, 'device:dev_01JF0000000000000000000000');
  expect(await device.mcp.appAvailable({ frameToken: 'foreign' }).catch(toKodaError)).toMatchObject(
    { code: 'rpc.forbidden' },
  );
  const app = await device.mcp
    .appToolCall({ frameToken: 'foreign', gestureToken: 'forged', tool: 'echo', args: {} })
    .catch(toKodaError);
  expect(app).toMatchObject({ code: 'rpc.forbidden' });
  const form = await device.mcp
    .respondElicitation({ id: 'eli_01JF0000000000000000000000', action: 'accept' })
    .catch(toKodaError);
  expect(form).toMatchObject({ code: 'rpc.forbidden' });
});
