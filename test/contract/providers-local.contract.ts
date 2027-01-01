import { describe, expect, it, onTestFinished } from 'vitest';
import { connectedLocal } from './seed';
import { LEGS } from './transport';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`local provider controls on the ${leg.name} Core`, () => {
    async function open() {
      const backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      onTestFinished(() => backend.close());
      const { connection, model } = await connectedLocal(backend.client);
      return { ...backend, connection, model };
    }

    it('L04 AC 40: removing the default leaves a choice until a valid credential is explicitly selected', async () => {
      const { client, connection, model } = await open();
      const primary = connection.credentials.find((credential) => credential.isDefault);
      if (!primary) throw new Error('missing default credential');
      const connectionId = connection.id;
      const { value: spare } = await client.providers.addCredential({
        connectionId,
        label: 'Alternate local',
        kind: 'local',
      });
      expect(spare.isDefault).toBe(false);
      await client.providers.test({ credentialId: spare.id });
      const read = async () =>
        (await client.providers.list({})).find((row) => row.id === connectionId);
      await client.providers.removeCredential({ id: primary.id });
      expect(await read()).toMatchObject({
        status: 'error',
        credentials: [{ id: spare.id, isDefault: false }],
      });
      await expect(
        client.providers.setDefaultCredential({ connectionId, credentialId: primary.id }),
      ).rejects.toMatchObject({ code: 'provider.not_found' });
      expect((await read())?.credentials.some((c) => c.isDefault)).toBe(false);
      const selected = await client.providers.setDefaultCredential({
        connectionId,
        credentialId: spare.id,
      });
      expect(selected.value).toMatchObject({
        status: 'connected',
        credentials: [{ id: spare.id, isDefault: true }],
      });
      expect(await read()).toEqual(selected.value);
      expect(await client.providers.profile({ modelId: model.id })).toMatchObject({
        slug: model.slug,
        contextWindow: model.contextWindow,
      });
    });

    it('L04 §5.7: cancelling a live pull ends its progress stream and a second cancellation is refused', async () => {
      const { client, connection, provider } = await open();
      provider?.script('POST', '/api/pull', {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
        chunks: ['{"status":"pulling manifest"}\n'],
        stall: true,
      });
      const { value: job } = await client.providers.pullModel({
        connectionId: connection.id,
        slug: 'sample:1b',
      });
      const states: string[] = [];
      let cancelled = false;
      for await (const frame of await client.providers.pullProgress(job)) {
        if (frame.type === 'end') states.push(frame.reason);
        else if (frame.type === 'snapshot') {
          states.push(frame.value.status);
          if (frame.value.status === 'running' && !cancelled) {
            expect((await client.providers.cancelPull(job)).value).toEqual({ ok: true });
            cancelled = true;
          }
        }
      }
      expect(cancelled).toBe(true);
      expect(states.slice(-2)).toEqual(['cancelled', 'completed']);
      await expect(client.providers.cancelPull(job)).rejects.toMatchObject({
        code: 'rpc.not_found',
      });
    });
  });
}
