import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { pdf } from '../../../../test/fixtures/scanned-pdf';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { desktopFixture, POLL, upload, type Desktop } from './m4-fixture';

export async function addScan(
  t: Desktop,
  agentId: string,
  pages: number,
  ocrModelId = t.model.modelId,
) {
  const file = await upload(t.client, 'scan.pdf', pdf(pages, pages));
  const {
    value: { items, skipped },
  } = await t.client.knowledge.addFiles({
    agentId,
    uploads: [file],
    readImages: 'model',
    ocrModelId,
  });
  expect(skipped).toEqual([]);
  expect(items).toHaveLength(1);
  return { id: items[0]!.id, blobId: file.blobId };
}

export function chunks(t: Desktop, id: string) {
  return t.db
    .prepare('SELECT id FROM knowledge_chunks WHERE item_id=? ORDER BY id')
    .pluck()
    .all(id);
}

export async function awaitStatus(t: Desktop, id: string, mode: 'indexed' | 'confirm') {
  await expect
    .poll(async () => {
      t.clock.advance(0);
      const item = await t.client.knowledge.get({ id });
      return item.paused?.reason ?? item.status;
    }, POLL)
    .toBe(mode);
  expect(t.db.inTransaction).toBe(false);
}

export const ocrLedger = (t: Desktop) =>
  t.db.prepare("SELECT status,agent_id FROM usage_events WHERE purpose='ocr'").all();

const catalogueSlug = 'gpt-5.4-mini';

export const listed = (req: { path: string }) =>
  req.path === '/v1/models'
    ? {
        status: 200,
        json: {
          object: 'list',
          data: [{ id: catalogueSlug, object: 'model', created: 0, owned_by: 'fake' }],
        },
      }
    : undefined;

export async function connectCloud(
  t: Desktop,
  kind: 'ocr' | 'transcription' | 'speech' | 'embedding',
) {
  const { providers } = t.client;
  const cloud = (await providers.list({})).find((row) => row.brand === 'openai')!;
  // Use a known catalogue key so the public override can expose the specialist route.
  const catalogueKey = 'openai/' + catalogueSlug;
  if (kind === 'embedding') {
    await providers.setModelOverride({
      catalogueKey,
      patch: { kind, embedding: { dimensions: 128, recallFloor: 0.35, vectorOnlyFloor: 0.5 } },
    });
  } else if (kind === 'speech') {
    await providers.setModelOverride({
      catalogueKey,
      patch: { kind, input: ['text'], output: ['audio'] },
    });
  } else if (kind === 'transcription') {
    await providers.setModelOverride({ catalogueKey, patch: { kind, input: ['audio'] } });
  } else {
    await providers.setPriceOverride({
      catalogueKey,
      rule: { currency: 'USD', base: { input: 1_000_000, output: 2_000_000 } },
    });
  }
  await authorize(t, cloud.id, 'Loopback');
  await providers.syncModels({ connectionId: cloud.id });
  const modelId = cloud.id + ':' + catalogueSlug;
  await providers.setModelEnabled({ modelId, enabled: true });
  return modelId;
}

export async function authorize(t: Desktop, connectionId: string, label: string) {
  const { providers } = t.client;
  const { value: credential } = await providers.addCredential({
    connectionId,
    kind: 'api-key',
    label,
    secretFormId: await t.providerForm(),
  });
  expect((await providers.test({ credentialId: credential.id })).value.ok).toBe(true);
  await providers.setDefaultCredential({ connectionId, credentialId: credential.id });
}

export async function embeddingDesktop(
  onCall: (texts: string[]) => void,
  ...routes: Parameters<typeof startVisionProvider>
) {
  const t = await desktopFixture(() =>
    startVisionProvider(listed, ...routes, (req) => {
      if (req.path !== '/v1/embeddings') return undefined;
      const { input } = JSON.parse(req.body) as { input: string[] };
      onCall(input);
      return {
        status: 200,
        json: {
          data: input.map((_, index) => ({ embedding: Array(128).fill(1), index })),
          usage: { prompt_tokens: 2, total_tokens: 2 },
        },
      };
    }),
  )();
  const model = await connectCloud(t, 'embedding');
  const { providers } = t.client;
  const providerId = (await providers.list({})).find((row) => row.brand === 'openai')!.id;
  await selectEmbedding(t, providerId, model);
  return { t, providerId, model };
}

export async function selectEmbedding(t: Desktop, providerId: string, model: string) {
  const { memory } = t.client;
  await memory.setEmbeddingModel({ kind: 'provider', providerId, model });
  await expect.poll(async () => (await memory.embeddingStatus({})).active?.model, POLL).toBe(model);
}

export async function paidFolder(t: Desktop, scan: Buffer) {
  const { agent } = await t.chat();
  const path = join(t.home, 'documents');
  await mkdir(path);
  const note = join(path, 'note.md');
  const image = join(path, 'scan.pdf');
  await writeFile(note, 'The port of Northwind.');
  await writeFile(image, scan);
  const grant = await t.grant(path, 'directory');
  const {
    value: { id },
  } = await t.client.knowledge.addFolder({ agentId: agent.id, grant });
  await awaitStatus(t, id, 'indexed');
  const enable = () =>
    t.client.knowledge.setMediaReading({
      id,
      readImages: 'model',
      ocrModelId: t.model.modelId,
    });
  return { id, agentId: agent.id, note, image, enable };
}

export async function settled(t: Desktop, id: string) {
  await expect
    .poll(
      async () => {
        t.clock.advance(0);
        const item = await t.client.knowledge.get({ id });
        return item.paused || (!item.syncing && item.status !== 'indexing');
      },
      { ...POLL, timeout: 30_000 },
    )
    .toBeTruthy();
  return t.client.knowledge.get({ id });
}
