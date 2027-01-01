import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { settingsFeature } from '@/features/settings';
import { createHarness, fixtureId, wrapClient } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { KnowledgeFiles } from './KnowledgeFiles';

afterEach(() => {
  vi.unstubAllGlobals();
  setDataLayerForTests(undefined);
});

it.each([
  {
    target: 'desktop',
    language: 'en',
    sizes: [100_000_001],
    message: 'Choose files of up to 100 MB each.',
  },
  {
    target: 'web',
    language: 'pt-BR',
    sizes: [1, 100_000_001],
    message: 'Escolha arquivos de até 100 MB cada.',
  },
  {
    target: 'web',
    language: 'en',
    sizes: Array<number>(201).fill(1),
    message: 'Choose up to 200 files at a time.',
  },
  {
    target: 'desktop',
    language: 'pt-BR',
    sizes: Array<number>(201).fill(1),
    message: 'Escolha até 200 arquivos por vez.',
  },
] as const)(
  'R539 refuses the entire $target batch before the first read ($language)',
  async ({ target, language, sizes, message }) => {
    initI18n({ agents: { en, 'pt-BR': ptBR }, settings: allWords(settingsFeature) }, language);
    const locale = language === 'en' ? en : ptBR;
    const h = createHarness({ target });
    setDataLayerForTests(h.layer);
    const add = vi.fn();
    render(
      <MemoryRouter>
        <KnowledgeFiles
          size="md"
          add={add}
          agentId={target === 'desktop' ? fixtureId('agt', 'nova') : undefined}
        />
      </MemoryRouter>,
    );
    const read = vi.fn(async () => {
      throw new Error('Unexpected file read');
    });
    const files = sizes.map((size, i) =>
      Object.defineProperties(new File([], i + '.txt', { type: 'text/plain' }), {
        size: { value: size },
        arrayBuffer: { value: read },
      }),
    );
    fireEvent.drop(screen.getByRole('button', { name: /Drop files|Solte arquivos/ }), {
      dataTransfer: { files },
    });
    const submit = screen.queryByRole('button', { name: locale.indexing.addFiles });
    if (submit) fireEvent.click(submit);
    const warning = await screen.findByRole('alert');
    expect(read).not.toHaveBeenCalled();
    expect(warning).toHaveTextContent(message);
    for (const rpc of [
      'app.pickGrants',
      'uploads.fromPaths',
      'uploads.begin',
      'knowledge.addFiles',
    ])
      expect(h.callsTo(rpc)).toHaveLength(0);
    expect(add).not.toHaveBeenCalled();
  },
);
it('R539 admits 200 files and 100 MB metadata, then cancels only the new receipts on the independent pending quota', async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  initI18n({ agents: { en, 'pt-BR': ptBR }, settings: allWords(settingsFeature) }, 'en');
  // The quota warning follows 19 sequential cancellations. Wait for the last reply
  // before querying it, even when the cleanup spans several DOM polling windows.
  const newReceipts = 19;
  let cancelled = 0;
  let finish!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const h = createHarness({
    target: 'web',
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'uploads.cancel'
          ? async (data, options) => {
              const result = await call(data, options);
              if (++cancelled === newReceipts) finish();
              return result;
            }
          : call,
      ),
  });
  setDataLayerForTests(h.layer);
  const add = vi.fn();
  render(
    <MemoryRouter>
      <KnowledgeFiles size="md" add={add} />
    </MemoryRouter>,
  );
  const file = (i: number) =>
    Object.assign(new File([], i + '.txt', { type: 'text/plain' }), {
      arrayBuffer: async () => new TextEncoder().encode('paper ' + i).buffer,
    });
  const select = async (files: File[]) => {
    fireEvent.drop(screen.getByRole('button', { name: /Drop files/ }), { dataTransfer: { files } });
    fireEvent.click(await screen.findByRole('button', { name: en.indexing.addFiles }));
  };
  await select([file(0)]);
  await waitFor(() => expect(add).toHaveBeenCalledOnce());
  const first = h.callsTo('uploads.commit')[0]!.input as { uploadId: string };
  const batch = Array.from({ length: 200 }, (_, i) => file(i + 1));
  // Exercise File.size at the decimal limit without allocating a real 100 MB payload.
  Object.defineProperty(batch[0]!, 'size', { value: 100_000_000 });
  await select(batch);
  await act(async () => cleanup);
  expect(await screen.findByRole('alert')).toHaveTextContent(en.indexing.uploadQuota);
  expect(h.callsTo('uploads.begin')).toHaveLength(21);
  const receipts = h
    .callsTo('uploads.commit')
    .slice(1)
    .map((c) => (c.input as { uploadId: string }).uploadId);
  expect(receipts).toHaveLength(newReceipts);
  for (const id of receipts) {
    expect(() => h.core.state.files.receipt(id)).toThrow(
      expect.objectContaining({ code: 'upload.not_found' }),
    );
  }
  expect(
    h.callsTo('uploads.cancel').map((c) => (c.input as { uploadId: string }).uploadId),
  ).toEqual(receipts);
  expect(h.core.state.files.receipt(first.uploadId).name).toBe('0.txt');
  expect(add).toHaveBeenCalledOnce();
  expect(h.callsTo('knowledge.addFiles')).toHaveLength(0);
});
