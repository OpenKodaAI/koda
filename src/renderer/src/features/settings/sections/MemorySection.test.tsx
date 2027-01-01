import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { it, expect } from 'vitest';
import { fixtureId, wrapClient } from '@/services/data/test-harness';
import { formatBytes } from '@/shared/lib/format';
import { setupSection } from './settings-test';
import { sectionViews } from '../components/section-views';

const Memory = sectionViews.memory;
const choose = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
it('L26 AC 19 shows manifest sizes without starting either transfer and keeps OCR consent separate', async () => {
  const h = await setupSection();
  const { assets } = await h.client.memory.embeddingStatus({});
  if (!assets) throw new Error('Missing assets');
  h.show(<Memory />);
  await screen.findByText(formatBytes(assets.e5.bytes), { exact: false });
  await screen.findByText(formatBytes(assets.ocr.bytes), { exact: false });
  expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(0);
  expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(0);
  await choose('Download local search');
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent('huggingface.co');
  expect(dialog).toHaveTextContent(formatBytes(assets.e5.bytes));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(0);
  await choose('Download text recognition');
  expect(await screen.findByRole('dialog')).toHaveTextContent('raw.githubusercontent.com');
  await choose('Download');
  await waitFor(() => expect(h.callsTo('knowledge.acceptOcrDownload')).toHaveLength(1));
  expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(0);
  await choose('Download local search');
  await choose('Download');
  await waitFor(() => expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(1));
  await choose('Use text only');
  await waitFor(() =>
    expect(h.callsTo('memory.setEmbeddingModel')[0]?.input).toMatchObject({ kind: 'none' }),
  );
});
it('shows corrupted assets and retries only after a second explicit consent', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'memory.embeddingStatus'
          ? async () => {
              const status = await core.client.memory.embeddingStatus({});
              if (status.assets && !status.assets.e5.ready)
                status.assets.e5.error = 'embedding.integrity';
              return status;
            }
          : call,
      ),
  });
  h.show(<Memory />);
  expect(await screen.findByText(/integrity check failed/i)).toBeInTheDocument();
  await choose('Retry local search download');
  expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(0);
  await choose('Download');
  await waitFor(() => expect(h.callsTo('memory.acceptModelDownload')).toHaveLength(1));
});
function fakeEmbedding() {
  const providerId = fixtureId('prv', 'demo');
  const provider = {
    id: providerId,
    brand: 'openai',
    status: 'connected',
    enabled: true,
    name: 'Demo provider',
    models: [],
    credentials: [],
    usage: [],
  };
  const model = {
    id: providerId + ':text-v1',
    slug: 'text-v1',
    tier: 'balanced',
    contextWindow: 4096,
    inputPricePerMTok: null,
    outputPricePerMTok: null,
    name: 'Text v1',
    kind: 'embedding',
    enabled: true,
    available: true,
    providerId,
  };
  return { provider, model };
}
it('shows unknown prices and sends explicit confirmation only to the reviewed provider and model', async () => {
  const attempts: unknown[] = [];
  const { provider, model } = fakeEmbedding();
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) => {
        if (path === 'providers.list') return async () => [provider];
        if (path === 'providers.models') return async () => [model];
        if (path !== 'memory.setEmbeddingModel') return call;
        return async (input) => {
          attempts.push(input);
          const code = 'embedding.confirm_required';
          if (attempts.length === 1)
            throw {
              data: {
                code,
                message: { key: code, params: { tokens: 2_000_000, costMicro: 'unknown' } },
                retryable: false,
              },
            };
          return { value: null, changeSeq: 0 };
        };
      }),
  });
  h.show(<Memory />);
  const picker = await screen.findByRole('combobox', { name: 'Provider search' });
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole('option', { name: /Text v1/ }));
  fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
  await waitFor(() => expect(picker).toHaveFocus());
  expect(attempts).toHaveLength(0);
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole('option', { name: /Text v1/ }));
  expect(attempts).toHaveLength(0);
  await choose('Use provider');
  const d = await screen.findByRole('dialog', { name: 'Confirm indexing cost' });
  expect(d).toHaveTextContent('2M');
  expect(d).toHaveTextContent('Cost unknown');
  expect(attempts[0]).toMatchObject({
    kind: 'provider',
    providerId: model.providerId,
    model: model.slug,
  });
  expect(attempts[0]).not.toHaveProperty('confirmEstimate');
  fireEvent.click(within(d).getByRole('button', { name: 'Confirm and start' }));
  await waitFor(() =>
    expect(attempts[1]).toMatchObject({
      kind: 'provider',
      providerId: model.providerId,
      model: model.slug,
      confirmEstimate: true,
    }),
  );
});
