import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectFakeCloud } from './fake-cloud';
import { keyForm } from './key-form';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/**
 * Rules both legs must answer alike after the M2 adversarial fixes (L04 §3, §4.1, §5.8, §5.9, §7;
 * L03 §3): `removeCredential` refused `provider.in_use` while an agent pins the key and done with
 * `force`; `updateConnection` refusing to move a stored key to another origin
 * (`provider.key_origin_changed`); a disabled model is `model.unavailable` and its agents read
 * `modelStatus: 'missing'`; `setFallback` drops the crossing consent when the fallback moves to
 * another connection; and the shapes of `secrets.list` / `secrets.reveal` for a provider key.
 * Every call goes through the validating client.
 */

const KEY = 'sk-proj-RULESCANARY-0123456789abcdef';

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
}

for (const leg of LEGS) {
  describe.runIf(leg.enabled)(`provider rules after the M2 fixes — ${leg.name} leg`, () => {
    let backend: ContractBackend | undefined;
    let client: KodaClient;

    beforeAll(async () => {
      backend = await leg.factory('team');
      client = backend.client;
      await client.vault.setup({
        method: 'passphrase',
        passphrase: 'correct horse battery staple',
      });
    }, 60_000);
    afterAll(() => backend?.close());

    it('L04 §2.5: the first sync and the catalogue honor an earlier user price', async () => {
      const isolated = await leg.factory('empty');
      try {
        const model = await connectFakeCloud(isolated, 'anthropic');
        const { providers } = isolated.client;
        const connected = await providers.models({ connectionId: model.providerId });
        const catalogue = await providers.catalogue({ brand: 'anthropic' });
        for (const list of [connected, catalogue]) {
          expect(list.find((row) => row.id === model.modelId)).toMatchObject({
            inputPricePerMTok: 2,
            outputPricePerMTok: 7,
          });
        }
      } finally {
        await isolated.close();
      }
    }, 30_000);

    /** A connected OpenAI row with one enabled chat model and its key. */
    async function connectedOpenAi() {
      const openai = (await client.providers.list({})).find((p) => p.brand === 'openai');
      if (!openai) throw new Error('no openai row');
      const saved = await client.providers.addCredential({
        connectionId: openai.id,
        kind: 'api-key',
        label: `Key ${openai.credentials.length + 1}`,
        secretFormId: await keyForm(client, KEY),
      });
      await expect
        .poll(async () => (await client.providers.list({})).find((p) => p.id === openai.id)?.status)
        .toBe('connected');
      await expect
        .poll(async () => (await client.providers.models({ connectionId: openai.id })).length)
        .toBeGreaterThan(0);
      const models = await client.providers.models({ connectionId: openai.id });
      const model = models.find((m) => m.enabled) ?? models[0];
      if (!model) throw new Error('no openai model');
      if (!model.enabled)
        await client.providers.setModelEnabled({ modelId: model.id, enabled: true });
      return { connectionId: openai.id, credentialId: saved.value.id, modelId: model.id };
    }

    it('removeCredential: provider.in_use while an agent pins the key, then force unpins it (L04 §5.2)', async () => {
      const openai = await connectedOpenAi();
      const agent = (await client.agents.list({})).items[0];
      if (!agent) throw new Error('no agent');
      const current = await client.agents.get({ id: agent.id });
      await client.agents.update({
        id: agent.id,
        rev: current.rev,
        patch: {
          providerId: openai.connectionId,
          modelId: openai.modelId,
          credentialId: openai.credentialId,
        },
      });
      expect((await client.agents.get({ id: agent.id })).modelStatus).toBe('ok');
      expect(await codeOf(client.providers.removeCredential({ id: openai.credentialId }))).toBe(
        'provider.in_use',
      );
      const forced = await client.providers.removeCredential({
        id: openai.credentialId,
        force: true,
      });
      expect(forced.value).toEqual({ ok: true, unpinnedAgents: [agent.id] });
      expect((await client.agents.get({ id: agent.id })).credentialId).toBeNull();
    });

    it('updateConnection: moving a keyed connection to another origin is provider.key_origin_changed (L04 §7)', async () => {
      const added = await client.providers.addConnection({
        kind: 'custom',
        name: 'Origin bound',
        baseUrl: 'https://one.example.com/v1',
      });
      await client.providers.addCredential({
        connectionId: added.value.id,
        kind: 'api-key',
        label: 'K',
        secretFormId: await keyForm(client, KEY),
      });
      expect(
        await codeOf(
          client.providers.updateConnection({
            id: added.value.id,
            baseUrl: 'https://two.example.com/v1',
          }),
        ),
      ).toBe('provider.key_origin_changed');
      // The same origin (another path) is not a move of the key.
      const moved = await client.providers.updateConnection({
        id: added.value.id,
        baseUrl: 'https://one.example.com/v2',
      });
      expect(moved.value.baseUrl).toBe('https://one.example.com/v2');
      expect(moved.value.credentials.every((c) => c.status !== 'ok')).toBe(true);
      await client.providers.removeConnection({ id: added.value.id, force: true });
    });

    it('a disabled model is model.unavailable and its agents read modelStatus missing (L04 §5.8, L10 §6)', async () => {
      const openai = await connectedOpenAi();
      const agent = (await client.agents.list({})).items[1];
      if (!agent) throw new Error('no second agent');
      const current = await client.agents.get({ id: agent.id });
      await client.agents.update({
        id: agent.id,
        rev: current.rev,
        patch: { providerId: openai.connectionId, modelId: openai.modelId },
      });
      await client.providers.setModelEnabled({ modelId: openai.modelId, enabled: false });
      expect((await client.agents.get({ id: agent.id })).modelStatus).toBe('missing');
      expect(
        await codeOf(client.providers.setDefault({ role: 'title', modelId: openai.modelId })),
      ).toBe('model.unavailable');
      await client.providers.setModelEnabled({ modelId: openai.modelId, enabled: true });
      expect((await client.agents.get({ id: agent.id })).modelStatus).toBe('ok');
    });

    it('setFallback: the crossing consent stays on the same connection and drops on another (L04 §5.9)', async () => {
      const openai = await connectedOpenAi();
      const set = await client.providers.setFallback({
        modelId: openai.modelId,
        enabled: true,
        allowCrossing: true,
      });
      expect(set.value.fallback.allowCrossing).toBe(true);
      const same = await client.providers.setFallback({ modelId: openai.modelId, enabled: true });
      expect(same.value.fallback.allowCrossing).toBe(true);
      // `team` connected a model on another connection (the real leg's fake Ollama) or none.
      const other = (await client.providers.models({ enabledOnly: true })).find(
        (m) => m.providerId !== openai.connectionId,
      );
      const moved = await client.providers.setFallback({
        modelId: other?.id ?? null,
        enabled: true,
      });
      expect(moved.value.fallback.allowCrossing).toBe(false);
    });

    it('providers.cancelPull: a job that is not a live pull is rpc.not_found (L04 §5.7)', async () => {
      expect(
        await codeOf(client.providers.cancelPull({ jobId: 'job_01JF0000000000000000000099' })),
      ).toBe('rpc.not_found');
    });

    it('secrets.list lists a provider key by owner with its hint only; secrets.reveal answers a value or a catalogued refusal (L03 §3)', async () => {
      const openai = await connectedOpenAi();
      const page = await client.secrets.list({
        ownerKind: 'provider',
        ownerId: openai.credentialId,
      });
      expect(page.items).toHaveLength(1);
      const [entry] = page.items;
      if (!entry) throw new Error('no secret');
      expect(entry).toMatchObject({ kind: 'api-key', ownerKind: 'provider', revealable: true });
      expect(entry.hint).toBe('sk-proj-…cdef');
      expect(JSON.stringify(page)).not.toContain(KEY);
      // The mock reveals its fixture key; a real Core asks the desktop for a native dialog, which
      // a headless contract run does not have (`core.no_host`).
      try {
        const shown = await client.secrets.reveal({ id: entry.id });
        expect(shown.value.value.endsWith('cdef')).toBe(true);
      } catch (error) {
        expect(['rpc.forbidden', 'rpc.cancelled', 'core.no_host']).toContain(
          (error as { code?: string }).code,
        );
      }
    });
  });
}
