import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { settingsFeature } from '@/features/settings';
import type { KnowledgeItem } from '@/domain';
import { loadAgentView, runCommand, toCoreForm } from '@/services';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { formatBytes } from '@/shared/lib/format';
import { emptyForm } from '../lib/creation';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { KnowledgeBlock } from './KnowledgeBlock';

beforeEach(async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  initI18n({ agents: { en, 'pt-BR': ptBR }, settings: allWords(settingsFeature) }, 'en');
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.unstubAllGlobals();
});

async function files(wizard = false) {
  const h = createHarness({ target: 'desktop' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing agent');
  const providers = h.core.state.providers;
  const connection = providers.connections.find(
    (c) => c.enabled && providers.status(c) === 'connected',
  );
  const base = providers.models.find((m) => m.connectionId === connection?.id);
  if (!base || !connection) throw new Error('Missing connection');
  const modelId = `${connection.id}:fixture-vision` as typeof base.id;
  providers.models.push(
    {
      ...base,
      id: modelId,
      enabled: true,
      available: true,
      profile: {
        ...base.profile,
        slug: 'fixture-vision',
        name: 'Fixture Vision',
        kind: 'chat',
        runtime: 'native',
        input: ['image', 'text'],
      },
    },
    {
      ...base,
      id: `${connection.id}:fixture-speech` as typeof base.id,
      enabled: true,
      available: true,
      profile: {
        ...base.profile,
        slug: 'fixture-speech',
        kind: 'transcription',
        runtime: 'native',
        input: ['audio'],
      },
    },
  );
  const onChange = vi.fn<(items: KnowledgeItem[]) => void>();
  render(
    <MemoryRouter>
      <KnowledgeBlock
        agentId={wizard ? undefined : agent.coreId}
        wizardModelId={wizard ? modelId : undefined}
        items={[]}
        onChange={onChange}
      />
    </MemoryRouter>,
  );
  const drop = (...files: File[]) =>
    fireEvent.drop(screen.getByRole('button', { name: /Drop files|Solte arquivos/ }), {
      dataTransfer: { files },
    });
  return { h, drop, agent, onChange, modelId, user: userEvent.setup() };
}
function media(name: string, type: string, bytes: number[]) {
  const data = new Uint8Array(bytes);
  return Object.assign(new File([data], name, { type }), { arrayBuffer: async () => data.buffer });
}
const photo = () => media('picture.jpg', 'image/jpeg', [255, 216, 255, 4, 5]);
const voice = () => media('interview.mp3', 'audio/mpeg', [73, 68, 51, 4, 5]);
const add = () => screen.getByRole('button', { name: 'Add files' });
async function chooseImages(user: ReturnType<typeof userEvent.setup>, mode: string) {
  await user.click(await screen.findByRole('combobox', { name: en.indexing.images }));
  await user.click(await screen.findByRole('option', { name: mode }));
}
it.each([false, true])(
  'L13: asks before standalone media and saves both choices through the real form projection (wizard %s)',
  async (wizard) => {
    const { h, drop, agent, onChange, modelId, user } = await files(wizard);
    drop(photo(), voice());
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('picture.jpg');
    expect(dialog).toHaveTextContent('interview.mp3');
    expect(add()).toBeDisabled();
    expect(h.callsTo('uploads.begin')).toHaveLength(0);
    await chooseImages(user, en.indexing.remote);
    expect(dialog).toHaveTextContent(en.indexing.charge);
    await user.click(await screen.findByRole('combobox', { name: en.indexing.model }));
    await user.click(await screen.findByRole('option', { name: /Fixture Vision/ }));
    expect(add()).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: en.indexing.transcribe }));
    expect(await screen.findByText(/fixture-speech/)).toBeVisible();
    await waitFor(() => expect(add()).toBeEnabled());
    await user.click(add());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const reading = { readImages: 'model', ocrModelId: modelId, transcribeMedia: true };
    let agentId = agent.coreId;
    if (wizard) {
      expect(h.callsTo('knowledge.addFiles')).toHaveLength(0);
      const knowledge = onChange.mock.calls[0]![0];
      expect(knowledge).toHaveLength(2);
      const form = toCoreForm({
        ...emptyForm(agent.mascot),
        tools: [],
        name: 'Media reviewer',
        role: 'Reviewer',
        instructions: 'Read documents and summarize the key points.',
        knowledge,
      });
      expect(form.knowledge).toMatchObject([reading, reading]);
      agentId = (await runCommand('agents.create', { form })).id;
    } else {
      expect(h.callsTo('knowledge.addFiles')[0]?.input).toMatchObject({ ...reading, agentId });
    }
    expect(await h.client.knowledge.list({ agentId })).toMatchObject([reading, reading]);
    drop(photo());
    expect(await screen.findByRole('dialog')).not.toHaveTextContent('fixture-speech');
    expect(screen.getByRole('checkbox', { name: en.indexing.transcribe })).not.toBeChecked();
    expect(add()).toBeDisabled();
  },
);
it('L13: waits for local OCR before adding an image and never submits a cancelled selection', async () => {
  const { h, drop, user } = await files();
  drop(photo());
  await chooseImages(user, en.indexing.device);
  const assets = h.core.state.embeddings.assets;
  if (!assets) throw new Error('No manifest');
  expect(await screen.findByText(formatBytes(assets.ocr.bytes), { exact: false })).toBeVisible();
  expect(add()).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Download text recognition' }));
  const ask = within(await screen.findByRole('dialog', { name: 'Download text recognition' }));
  await user.click(ask.getByRole('button', { name: 'Cancel' }));
  const selection = await screen.findByRole('dialog', { name: en.indexing.readFiles });
  await user.click(within(selection).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(h.callsTo('uploads.begin')).toHaveLength(0);
  expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(0);
  drop(photo());
  await chooseImages(user, en.indexing.device);
  await user.click(await screen.findByRole('button', { name: 'Download text recognition' }));
  await user.click(await screen.findByRole('button', { name: 'Download' }));
  await waitFor(() => expect(add()).toBeEnabled());
  await user.click(add());
  await waitFor(() =>
    expect(h.callsTo('knowledge.addFiles')[0]?.input).toMatchObject({
      readImages: 'local',
      transcribeMedia: false,
    }),
  );
});
it('L13: keeps an unlabelled image out of the creation draft until its verified type can be read', async () => {
  const { h, drop, onChange, user } = await files(true);
  drop(media('scan', 'application/octet-stream', [255, 216, 255, 4, 5]));
  await user.click(add());
  expect(await screen.findByText(en.indexing.chooseImages)).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
  await waitFor(() => expect(h.callsTo('uploads.cancel')).toHaveLength(1));
  expect(h.callsTo('knowledge.addFiles')).toHaveLength(0);
});
it('L13: explains a missing transcription route and sends no upload', async () => {
  const { h, drop, user } = await files();
  for (const model of h.core.state.providers.models) {
    if (model.profile.kind === 'transcription') model.enabled = false;
  }
  drop(voice());
  await user.click(await screen.findByRole('checkbox', { name: en.indexing.transcribe }));
  expect(await screen.findByText(en.indexing.voiceSetup)).toBeVisible();
  expect(add()).toBeDisabled();
  expect(h.callsTo('uploads.begin')).toHaveLength(0);
});
it('L13: surfaces a lost route, releases the rejected upload and retries only on request', async () => {
  const { h, drop, user } = await files();
  drop(voice());
  await user.click(await screen.findByRole('checkbox', { name: en.indexing.transcribe }));
  await waitFor(() => expect(add()).toBeEnabled());
  const route = h.core.state.providers.models.find((m) => m.profile.slug === 'fixture-speech');
  if (!route) throw new Error('Missing transcription fixture');
  route.enabled = false;
  await user.click(add());
  expect(await screen.findByText('Connect a compatible voice model to continue.')).toBeVisible();
  expect(h.callsTo('uploads.cancel')).toHaveLength(1);
  expect(h.callsTo('knowledge.addFiles')).toHaveLength(1);
  expect(screen.getByRole('checkbox', { name: en.indexing.transcribe })).toBeChecked();
  route.enabled = true;
  await user.click(add());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(h.callsTo('knowledge.addFiles')).toHaveLength(2);
});

it('L13: shows the OCR warning and exact byte count in Brazilian Portuguese', async () => {
  initI18n({ agents: { en, 'pt-BR': ptBR }, settings: allWords(settingsFeature) }, 'pt-BR');
  const { h, drop, user } = await files();
  drop(photo());
  expect(await screen.findByText(ptBR.indexing.chooseImages)).toBeVisible();
  await user.click(screen.getByRole('combobox', { name: ptBR.indexing.images }));
  await user.click(await screen.findByRole('option', { name: ptBR.indexing.device }));
  const download = 'Baixar reconhecimento de texto';
  await user.click(await screen.findByRole('button', { name: download }));
  const ask = await screen.findByRole('dialog', { name: download });
  const { assets } = h.core.state.embeddings;
  if (!assets) throw new Error('No manifest');
  expect(ask).toHaveTextContent(assets.ocr.bytes.toLocaleString('pt-BR') + ' bytes');
  expect(ask).toHaveTextContent('raw.githubusercontent.com');
  await user.click(within(ask).getByRole('button', { name: 'Cancelar' }));
  expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(0);
  expect(h.callsTo('uploads.begin')).toHaveLength(0);
});

it('R501: the wizard can stage a recording for its native audio chat without a specialist', async () => {
  const { h, drop, user, modelId, agent, onChange } = await files(true);
  const providers = h.core.state.providers;
  const chat = providers.models.find((m) => m.id === modelId);
  if (!chat) throw new Error('Missing chat');
  chat.profile.input = ['text', 'audio'];
  for (const model of providers.models)
    if (model.profile.kind === 'transcription') model.enabled = false;
  expect((await h.client.voice.capabilities({})).dictation).toBe(false);
  drop(voice());
  await user.click(await screen.findByRole('checkbox', { name: en.indexing.transcribe }));
  expect(await screen.findByText(/fixture-vision/)).toBeVisible();
  await waitFor(() => expect(add()).toBeEnabled());
  await user.click(add());
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
  const form = toCoreForm({
    ...emptyForm(agent.mascot),
    modelId,
    providerId: chat.connectionId,
    name: 'Audio reviewer',
    role: 'Reviewer',
    instructions: 'Transcribe the supplied interviews.',
    tools: [],
    knowledge: onChange.mock.calls[0]![0],
  });
  const { id: agentId } = await runCommand('agents.create', { form });
  expect(await h.client.knowledge.list({ agentId })).toMatchObject([
    { name: 'interview.mp3', transcribeMedia: true },
  ]);
  expect((await h.client.voice.capabilities({ agentId })).via?.model).toBe(chat.profile.slug);
  expect(h.callsTo('voice.transcribe')).toHaveLength(0);
});
