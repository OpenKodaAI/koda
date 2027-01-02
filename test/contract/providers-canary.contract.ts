import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_CLI_KINDS, agentCli } from '@koda/contracts/providers/agent-clis';
import type { KodaClient } from '@koda/contracts/rpc';
import { meta } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { LEGS, type ContractBackend } from './transport';

/**
 * L04 AC 1 / L26 AC 10 canary (breakdown §4): a key typed through the Secure Form reaches the
 * vault and nothing else. Every `providers.*` and `secrets.*` procedure runs through the validating
 * client (so each answer is parsed with the contract schemas) and the recorded RPC traffic is
 * scanned for the key bytes; the only call allowed to carry them is `secrets.submitRequested`'s
 * input, the form submit itself.
 *
 * Both legs: the real leg's test build reaches the fake provider server for every brand
 * (`KODA_TEST_PROVIDER_BASE`, L28 §5.3), which answers the wrong key's test with a scripted 401.
 * On the real leg the scan also covers every file of the data directory (database, WAL, logs)
 * and the fake server's recorded requests, where the key may appear only as the auth header
 * (breakdown §4.1 rule 2).
 */

const CANARY = 'sk-ant-api03-KODACANARY7f3a9c1e5b';
const BAD = 'sk-invalid-KODACANARY000000000';
const PASSPHRASE = 'correct horse battery staple';

type Step = <T>(path: string, run: () => Promise<T>) => Promise<T | undefined>;

const keyField = {
  name: 'key',
  label: 'API key',
  kind: 'secret' as const,
  required: true,
  secretKind: 'api-key' as const,
};

async function typed(client: KodaClient, step: Step, value: string): Promise<string | undefined> {
  const form = await step('secrets.createForm', () =>
    client.secrets.createForm({
      purposeKey: 'providers.add_key',
      fields: [keyField],
      target: { kind: 'provider-credential' },
    }),
  );
  if (!form) return undefined;
  await step('secrets.submitRequested', () =>
    client.secrets.submitRequested({ requestId: form.value.requestId, value }),
  );
  return form.value.requestId;
}

/** What the real leg scripts on the fake provider server before a step (no-ops on the mock). */
interface Hooks {
  /** The next model listing answers 401 (the wrong key's draft test). */
  denyNextListing(): void;
  /** The next catalogue download answers 304 (the fake's default `api.json` is refused). */
  catalogueUnchanged(): void;
}

/** One pass over every providers procedure, starting from an empty Core. */
async function script(client: KodaClient, step: Step, hooks: Hooks): Promise<void> {
  const cancelled = await step('secrets.createForm', () =>
    client.secrets.createForm({
      purposeKey: 'providers.add_key',
      fields: [keyField],
      target: { kind: 'provider-credential' },
    }),
  );
  if (cancelled)
    await step('secrets.cancelRequested', () =>
      client.secrets.cancelRequested({ requestId: cancelled.value.requestId }),
    );

  const options = await step('providers.subscriptionOptions', () =>
    client.providers.subscriptionOptions({}),
  );
  expect(options?.map((o) => o.brand)).toEqual(AGENT_CLI_KINDS.map((kind) => agentCli(kind).brand));
  const rows = (await step('providers.list', () => client.providers.list({}))) ?? [];
  const anthropic = rows.find((row) => row.brand === 'anthropic');
  const ollama = rows.find((row) => row.brand === 'ollama');
  if (!anthropic || !ollama) throw new Error('the seeded brand rows are missing');
  await step('providers.catalogue', () => client.providers.catalogue({ brand: 'anthropic' }));

  const bad = await typed(client, step, BAD);
  hooks.denyNextListing();
  if (bad)
    await step('providers.test', () =>
      client.providers.test({ draft: { brand: 'anthropic', kind: 'api-key', secretFormId: bad } }),
    );
  const good = await typed(client, step, CANARY);
  if (good)
    await step('providers.test', () =>
      client.providers.test({ draft: { brand: 'anthropic', kind: 'api-key', secretFormId: good } }),
    );
  const credential = good
    ? await step('providers.addCredential', () =>
        client.providers.addCredential({
          connectionId: anthropic.id,
          kind: 'api-key',
          label: 'Work key',
          secretFormId: good,
        }),
      )
    : undefined;
  const second = await typed(client, step, `${CANARY}2`);
  const spare = second
    ? await step('providers.addCredential', () =>
        client.providers.addCredential({
          connectionId: anthropic.id,
          kind: 'api-key',
          label: 'Spare key',
          secretFormId: second,
        }),
      )
    : undefined;
  if (credential) {
    await step('providers.test', () =>
      client.providers.test({ credentialId: credential.value.id }),
    );
    await step('providers.updateCredential', () =>
      client.providers.updateCredential({ id: credential.value.id, rotateOnLimit: true }),
    );
  }
  if (spare) {
    await step('providers.setDefaultCredential', () =>
      client.providers.setDefaultCredential({
        connectionId: anthropic.id,
        credentialId: spare.value.id,
      }),
    );
    if (credential)
      await step('providers.setDefaultCredential', () =>
        client.providers.setDefaultCredential({
          connectionId: anthropic.id,
          credentialId: credential.value.id,
        }),
      );
    await step('providers.removeCredential', () =>
      client.providers.removeCredential({ id: spare.value.id }),
    );
  }

  await step('providers.syncModels', () =>
    client.providers.syncModels({ connectionId: anthropic.id }),
  );
  const models =
    (await step('providers.models', () =>
      client.providers.models({ kind: 'chat', connectionId: anthropic.id }),
    )) ?? [];
  const model = models[0];
  if (model) {
    await step('providers.profile', () => client.providers.profile({ modelId: model.id }));
    await step('providers.resolveEffort', () =>
      client.providers.resolveEffort({ modelId: model.id, effort: 'max' }),
    );
    await step('providers.modelUsage', () => client.providers.modelUsage({ modelId: model.id }));
    await step('providers.setModelEnabled', () =>
      client.providers.setModelEnabled({ modelId: model.id, enabled: true }),
    );
    await step('providers.setDefault', () =>
      client.providers.setDefault({ role: 'fast', modelId: model.id }),
    );
    await step('providers.setFallback', () =>
      client.providers.setFallback({ modelId: model.id, enabled: true }),
    );
  }
  await step('providers.defaults', () => client.providers.defaults({}));
  await step('providers.setDefaultEffort', () =>
    client.providers.setDefaultEffort({ effort: 'high' }),
  );
  await step('providers.setModelOverride', () =>
    client.providers.setModelOverride({
      catalogueKey: 'anthropic/claude-sonnet-5-5',
      patch: { contextWindow: 200_000 },
    }),
  );
  await step('providers.setPriceOverride', () =>
    client.providers.setPriceOverride({
      catalogueKey: 'anthropic/claude-sonnet-5-5',
      rule: { currency: 'USD', base: { input: 3_000_000, output: 15_000_000 } },
    }),
  );
  hooks.catalogueUnchanged();
  await step('providers.refreshCatalogue', () => client.providers.refreshCatalogue({}));
  await step('providers.refreshUsage', () =>
    client.providers.refreshUsage({ connectionId: anthropic.id }),
  );

  const custom = await step('providers.addConnection', () =>
    client.providers.addConnection({
      kind: 'custom',
      name: 'Team gateway',
      baseUrl: 'https://llm.example.com/v1',
    }),
  );
  if (custom) {
    await step('providers.updateConnection', () =>
      client.providers.updateConnection({ id: custom.value.id, maxInFlight: 2 }),
    );
    await step('providers.removeConnection', () =>
      client.providers.removeConnection({ id: custom.value.id }),
    );
  }
  await step('providers.discoverLocal', () => client.providers.discoverLocal({}));
  // A pull needs a connected local server (the connection's default credential is `local`).
  await step('providers.addCredential', () =>
    client.providers.addCredential({ connectionId: ollama.id, kind: 'local', label: 'Local' }),
  );
  const pull = await step('providers.pullModel', () =>
    client.providers.pullModel({ connectionId: ollama.id, slug: 'gemma4:4b' }),
  );
  if (pull) {
    const frames = await step('providers.pullProgress', () =>
      client.providers.pullProgress({ jobId: pull.value.jobId }),
    );
    if (frames) for await (const _frame of frames) void _frame;
    // The job has ended, so there is nothing to cancel: the catalogued answer is rpc.not_found.
    await step('providers.cancelPull', async () => {
      const code = await client.providers.cancelPull({ jobId: pull.value.jobId }).then(
        () => 'ok',
        (error: unknown) => (error as { code?: string }).code ?? String(error),
      );
      if (code !== 'rpc.not_found') throw new Error(`cancelled an ended job: ${code}`);
    });
  }
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(
    `providers canary on the ${leg.name} Core (L04 AC 1, L26 AC 10)`,
    () => {
      let backend: ContractBackend | undefined;
      const failures: string[] = [];
      beforeAll(async () => {
        backend = await leg.factory('team');
        await backend.client.vault.setup({ method: 'passphrase', passphrase: PASSPHRASE });
        const step: Step = async (path, run) => {
          try {
            return await run();
          } catch (error) {
            failures.push(`${path} ${(error as { code?: string }).code ?? String(error)}`);
            return undefined;
          }
        };
        const provider = backend.provider;
        await script(backend.client, step, {
          denyNextListing: () =>
            provider?.script('GET', '/v1/models', {
              status: 401,
              json: { error: { message: 'invalid x-api-key' } },
            }),
          catalogueUnchanged: () => provider?.script('GET', '/api.json', { status: 304 }),
        });
      }, 60_000);
      afterAll(async () => {
        await backend?.close();
        backend = undefined;
      });

      it('L30 AC 2: every providers.* and secrets.* procedure answers in the contract shapes', () => {
        const calls = backend?.calls ?? [];
        const called = new Set(calls.map((call) => call.path));
        const scope = Object.keys(meta).filter(
          (path) =>
            path.startsWith('providers.') ||
            ['secrets.createForm', 'secrets.submitRequested', 'secrets.cancelRequested'].includes(
              path,
            ),
        );
        // The script only takes allowed paths: a failure is a schema violation or a mock bug.
        expect(failures).toEqual([]);
        for (const path of scope) expect(called.has(path), `${path} not exercised`).toBe(true);
      });

      it('L04 AC 1: the key bytes appear in no RPC answer, error or other input', () => {
        const calls = backend?.calls ?? [];
        expect(calls.length).toBeGreaterThan(30);
        for (const call of calls) {
          const carriesKey = call.path === 'secrets.submitRequested';
          const traffic = JSON.stringify({
            input: carriesKey ? null : call.input,
            output: call.output,
            error: call.error ? { ...call.error, message: call.error.message } : null,
          });
          expect(traffic, call.path).not.toContain('KODACANARY');
        }
      });

      // The real leg has a data directory and a vendor to scan; the mock has neither.
      if (leg.name === 'real')
        it('L04 AC 1: the data directory and the vendor requests hold no key outside the auth header', async () => {
          const { dataDir, provider } = backend ?? {};
          if (!dataDir || !provider)
            throw new Error('the real leg has a data dir and a fake server');
          for (const file of await filesUnder(dataDir)) {
            const bytes = await readFile(file);
            expect(bytes.includes('KODACANARY'), file).toBe(false);
          }
          for (const request of provider.requests) {
            const { authorization, 'x-api-key': apiKey, ...rest } = request.headers;
            expect(JSON.stringify([request.path, request.body, rest])).not.toContain('KODACANARY');
            for (const header of [authorization, apiKey]) {
              if (typeof header === 'string' && header.includes('KODACANARY'))
                expect(header.replace(/^Bearer /, '')).toMatch(
                  /^sk-(ant-api03|invalid)-KODACANARY/,
                );
            }
          }
        });

      it('L04 AC 2: a wrong key tests as auth_failed inside the result, never thrown', () => {
        // The two draft tests of the script (the real leg's team seed also tests its Ollama).
        const tests = (backend?.calls ?? []).filter(
          (call) =>
            call.path === 'providers.test' &&
            typeof call.input === 'object' &&
            call.input !== null &&
            'draft' in call.input,
        );
        const outcomes = tests.map(
          (call) =>
            (call.output as { value: { ok: boolean; error?: { code: string } } } | undefined)
              ?.value,
        );
        expect(outcomes[0]).toMatchObject({ ok: false, error: { code: 'provider.auth_failed' } });
        expect(outcomes[1]).toMatchObject({ ok: true });
      });
    },
  );
}

/** Every file under `dir`, recursively. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
    ),
  );
  return nested.flat();
}

/** Feed topics written after `after` (the L28 §5.4 behaviour cases read state and feed). */
async function topicsSince(client: KodaClient, after: number): Promise<string[]> {
  const end = (
    await client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    })
  ).changeSeqHead;
  const out: string[] = [];
  if (end <= after) return out;
  const feed = await client.feed.changes({ after, streamId: `providers-${after}-${end}` });
  for (let cursor = after; cursor < end;) {
    const next = await feed.next();
    if (next.done || next.value.type !== 'items') break;
    for (const item of next.value.items) out.push(item.topic);
    cursor = next.value.cursor;
  }
  await feed.return(undefined);
  return [...new Set(out)];
}

async function headOf(client: KodaClient): Promise<number> {
  const hello = await client.system.hello({
    contractVersion: CONTRACT_VERSION,
    client: { kind: 'dev', version: '1' },
  });
  return hello.changeSeqHead;
}

/** A connected Anthropic row from an empty Core, through the Secure Form. */
async function connected(client: KodaClient) {
  const form = await client.secrets.createForm({
    purposeKey: 'providers.add_key',
    fields: [keyField],
    target: { kind: 'provider-credential' },
  });
  await client.secrets.submitRequested({ requestId: form.value.requestId, value: CANARY });
  const rows = await client.providers.list({});
  const anthropic = rows.find((row) => row.brand === 'anthropic');
  if (!anthropic) throw new Error('no anthropic row');
  const credential = await client.providers.addCredential({
    connectionId: anthropic.id,
    kind: 'api-key',
    label: 'Work key',
    secretFormId: form.value.requestId,
  });
  // The system test and the first sync after a key save run in the background on the real Core
  // (L04 §4.1, §5.4): wait for their outcome, which the mock applies at once.
  await expect
    .poll(async () => {
      const row = (await client.providers.list({})).find((r) => r.id === anthropic.id);
      return row?.status === 'connected' && row.models.length > 0;
    })
    .toBe(true);
  await expect.poll(async () => (await client.providers.defaults({})).chat).not.toBeNull();
  return { connectionId: anthropic.id, credentialId: credential.value.id };
}

/**
 * Behaviour cases for the providers commands the M2 screens call most (L28 §5.4). They sit here,
 * not in `behaviour.list.json`, whose ten entries `scripts/contract-top-commands.ts` maintains.
 */
const SCENARIOS: Record<string, (client: KodaClient) => Promise<void>> = {
  'providers.addCredential': async (client) => {
    const before = await headOf(client);
    const { connectionId } = await connected(client);
    const row = (await client.providers.list({})).find((r) => r.id === connectionId);
    expect(row?.status).toBe('connected');
    expect((await client.providers.defaults({})).chat).not.toBeNull();
    expect(await topicsSince(client, before)).toContain('providers');
  },
  'providers.syncModels': async (client) => {
    const { connectionId } = await connected(client);
    const before = await headOf(client);
    const again = await client.providers.syncModels({ connectionId });
    expect(again.value).toEqual({ added: 0, removed: 0, updated: 0 });
    expect(await topicsSince(client, before)).toEqual([]);
  },
  'providers.setDefault': async (client) => {
    await connected(client);
    const [model] = await client.providers.models({ kind: 'chat', enabledOnly: true });
    if (!model) throw new Error('no enabled model');
    const before = await headOf(client);
    const { value } = await client.providers.setDefault({ role: 'fast', modelId: model.id });
    expect(value.fast).toBe(model.id);
    expect((await client.providers.defaults({})).fast).toBe(model.id);
    expect(await topicsSince(client, before)).toEqual(['providers']);
  },
  'providers.removeCredential': async (client) => {
    const { connectionId, credentialId } = await connected(client);
    const { value } = await client.providers.removeCredential({ id: credentialId });
    expect(value).toEqual({ ok: true, unpinnedAgents: [] });
    const row = (await client.providers.list({})).find((r) => r.id === connectionId);
    expect(row?.credentials).toEqual([]);
    expect(row?.status).toBe('disconnected');
  },
};

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`providers behaviour on the ${leg.name} Core (L28 §5.4)`, () => {
    for (const [command, scenario] of Object.entries(SCENARIOS)) {
      it(`L30 AC 2: ${command}`, async () => {
        const backend = await leg.factory('team');
        await backend.client.vault.setup({ method: 'passphrase', passphrase: PASSPHRASE });
        try {
          await scenario(backend.client);
        } finally {
          await backend.close();
        }
      });
    }
  });
}
