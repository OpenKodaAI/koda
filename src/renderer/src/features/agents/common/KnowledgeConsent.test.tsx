import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { runCommand, loadAgentView } from '@/services';
import { settingsFeature } from '@/features/settings';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { formatBytes } from '@/shared/lib/format';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { KnowledgeDetails } from './KnowledgeDetails';

afterEach(() => setDataLayerForTests(undefined));

async function setup(locale: 'en' | 'pt-BR' = 'en', target: 'desktop' | 'pwa' = 'desktop') {
  initI18n({ agents: { en, 'pt-BR': ptBR }, settings: allWords(settingsFeature) }, locale);
  const h = createHarness({ target });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const source = await runCommand('knowledge.addLink', {
    agentId: agent.coreId,
    url: 'https://example.test/recording',
  });
  const { item } = h.core.state.knowledge.get(source.id);
  delete item.error;
  item.status = 'indexing';
  const indexing = (locale === 'en' ? en : ptBR).indexing;
  function show() {
    render(<KnowledgeDetails item={item} change={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: indexing.docs }));
  }
  return { h, item, indexing, show };
}
const button = (name: string) => screen.findByRole('button', { name });

it('L13: discloses the manifest and host and starts no transfer on cancellation or a stale manifest', async () => {
  const { h, item, show } = await setup();
  item.readImages = 'local';
  const assets = h.core.state.embeddings.assets;
  if (!assets) throw new Error('Missing assets');
  const refresh = () =>
    act(async () => h.layer.cache.refetch(h.layer.cache.entry('memory.embeddingStatus', {}).key));
  show();
  expect(await screen.findByText(formatBytes(assets.ocr.bytes), { exact: false })).toBeVisible();
  const ask = async () => {
    fireEvent.click(await button('Download text recognition'));
    const dialog = await screen.findByRole('dialog', { name: 'Download text recognition' });
    expect(dialog).toHaveTextContent('raw.githubusercontent.com');
    expect(dialog).toHaveTextContent(formatBytes(assets.ocr.bytes));
    expect(dialog).toHaveTextContent(assets.ocr.bytes.toLocaleString('en'));
    return within(dialog);
  };
  const first = await ask();
  fireEvent.click(first.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByRole('dialog', { name: item.name })).toBeVisible();
  await ask();
  assets.ocr.bytes += 1;
  await refresh();
  expect(screen.queryByRole('dialog', { name: 'Download text recognition' })).toBeNull();
  expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(0);
  const last = await ask();
  fireEvent.click(last.getByRole('button', { name: 'Download' }));
  await waitFor(() => expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(1));
  expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(0);
});
it('L13: shows OCR progress and integrity failure before asking again', async () => {
  const { h, item, show } = await setup();
  item.readImages = 'local';
  const file = h.core.state.embeddings.assets?.ocr;
  if (!file) throw new Error('Missing assets');
  file.downloading = true;
  file.received = 425_000;
  show();
  expect(
    await screen.findByText(
      'Downloading ' + formatBytes(file.received) + ' of ' + formatBytes(file.bytes),
    ),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Download text recognition' })).toBeNull();
  file.downloading = false;
  file.error = 'embedding.integrity';
  await act(async () =>
    h.layer.cache.refetch(h.layer.cache.entry('memory.embeddingStatus', {}).key),
  );
  expect(await screen.findByText(/integrity check failed/i)).toBeVisible();
  fireEvent.click(await button('Retry text recognition download'));
  expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(0);
  expect(await screen.findByRole('dialog', { name: 'Download text recognition' })).toBeVisible();
});

it.each(['en', 'pt-BR'] as const)(
  'L13: asks for each stage independently and forwards only the displayed estimate in %s',
  async (locale) => {
    const { h, item, show } = await setup(locale);
    const pt = locale === 'pt-BR';
    const confirm = pt ? 'Confirmar esta estimativa' : 'Confirm this estimate';
    const first = 'a'.repeat(64),
      second = 'b'.repeat(64);
    const modelId = 'vision-e2e';
    item.paused = {
      reason: 'confirm',
      purpose: 'ocr',
      pages: 201,
      modelId,
      estimateId: first,
      costMicro: 1,
      tokens: 0,
    };
    show();
    const firstAction = await button(confirm);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(pt ? 'Reconhecimento de texto' : 'Text recognition');
    expect(dialog).toHaveTextContent(pt ? '201 páginas' : '201 pages');
    expect(dialog).toHaveTextContent(modelId);
    expect(dialog).toHaveTextContent(pt ? /<\s*US\$\s*0,001/ : /<\s*\$0\.001/);
    expect(dialog).not.toHaveTextContent('0 tokens');
    expect(h.callsTo('knowledge.resume')).toHaveLength(0);
    fireEvent.click(firstAction);
    fireEvent.click(firstAction);
    await waitFor(() => expect(item.paused).toBeUndefined());
    expect(h.callsTo('knowledge.resume').map((c) => c.input)).toEqual([
      { id: item.id, confirmEstimate: true, idempotencyKey: expect.any(String), estimateId: first },
    ]);
    item.status = 'indexing';
    item.paused = {
      reason: 'confirm',
      purpose: 'embedding',
      modelId: 'embed-e2e',
      estimateId: second,
      costMicro: 12340000,
      tokens: 1234567,
    };
    await act(async () =>
      h.layer.cache.refetch(h.layer.cache.entry('knowledge.get', { id: item.id }).key),
    );
    const next = await button(confirm);
    expect(next).toBeEnabled();
    expect(dialog).toHaveTextContent(pt ? 'Indexação semântica' : 'Semantic indexing');
    expect(dialog).toHaveTextContent('embed-e2e');
    expect(dialog).not.toHaveTextContent(modelId);
    expect(dialog).toHaveTextContent(pt ? '1.234.567 tokens' : '1,234,567 tokens');
    expect(dialog).toHaveTextContent(pt ? /US\$\s*12,34/ : '$12.34');
    expect(h.callsTo('knowledge.resume')).toHaveLength(1);
    fireEvent.click(next);
    await waitFor(() => expect(h.callsTo('knowledge.resume')).toHaveLength(2));
    expect(h.callsTo('knowledge.resume')[1]?.input).toEqual({
      id: item.id,
      confirmEstimate: true,
      idempotencyKey: expect.any(String),
      estimateId: second,
    });
  },
);

it('L13: reports transcription time and unknown cost and lets the owner check the budget again', async () => {
  const { h, item, show } = await setup();
  item.paused = {
    reason: 'budget',
    estimateId: 'e'.repeat(64),
    purpose: 'transcription',
    modelId: 'voice-e2e',
    durationMs: 32_525,
    tokens: 0,
    costMicro: null,
  };
  show();
  const action = await button('Check budget again');
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent('Transcription');
  expect(dialog).toHaveTextContent('voice-e2e');
  expect(dialog).toHaveTextContent('32.525 s');
  expect(dialog).toHaveTextContent('Cost unknown');
  expect(dialog).not.toHaveTextContent('0 tokens');
  expect(screen.queryByRole('button', { name: 'Confirm this estimate' })).toBeNull();
  fireEvent.click(action);
  await waitFor(() => expect(h.callsTo('knowledge.resume')).toHaveLength(1));
  expect(h.callsTo('knowledge.resume')[0]?.input).toEqual({
    id: item.id,
    confirmEstimate: true,
    idempotencyKey: expect.any(String),
    estimateId: 'e'.repeat(64),
  });
});

it('L13: refreshes a superseded estimate without automatically approving its replacement', async () => {
  const { h, item, show } = await setup();
  const first = 'a'.repeat(64),
    second = 'b'.repeat(64);
  item.paused = {
    reason: 'confirm',
    purpose: 'ocr',
    pages: 201,
    estimateId: first,
    costMicro: null,
    tokens: 0,
  };
  show();
  const action = await button('Confirm this estimate');
  item.paused = { ...item.paused, estimateId: second, pages: 304 };
  fireEvent.click(action);
  expect(await screen.findByText(/304 pages/)).toBeInTheDocument();
  expect(h.callsTo('knowledge.resume').map((c) => c.input)).toEqual([
    { id: item.id, confirmEstimate: true, idempotencyKey: expect.any(String), estimateId: first },
  ]);
  expect(await button('Confirm this estimate')).toBeEnabled();
  expect(item.paused?.estimateId).toBe(second);
});

it('R546: requests a complete local reread only through the labelled action', async () => {
  const { h, item, show } = await setup();
  item.status = 'indexed';
  show();
  fireEvent.click(await button('Reread files'));
  await waitFor(() =>
    expect(h.callsTo('knowledge.setMediaReading')[0]?.input).toMatchObject({
      id: item.id,
      reread: true,
    }),
  );
});
it('R546: a paired edit can disable transcription without submitting the paid image model', async () => {
  const { h, item, show } = await setup('en', 'pwa');
  item.status = 'indexed';
  item.transcribeMedia = true;
  item.readImages = 'model';
  item.ocrModelId = 'offline-model';
  show();
  const check = await screen.findByRole('checkbox', { name: en.indexing.transcribe });
  fireEvent.click(check);
  fireEvent.click(await button('Save'));
  await waitFor(() =>
    expect(h.callsTo('knowledge.setMediaReading')[0]?.input).toMatchObject({
      id: item.id,
      transcribeMedia: false,
    }),
  );
  const request = h.callsTo('knowledge.setMediaReading')[0]!.input;
  expect(request).not.toHaveProperty('readImages');
  expect(request).not.toHaveProperty('ocrModelId');
  expect(request).not.toHaveProperty('reread');
  await waitFor(() => expect(h.core.state.knowledge.get(item.id).item.transcribeMedia).toBe(false));
  expect(h.core.state.knowledge.get(item.id).item.ocrModelId).toBe('offline-model');
});
