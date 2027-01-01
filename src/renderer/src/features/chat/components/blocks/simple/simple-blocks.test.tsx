import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import { DataLayerProvider } from '@/services';
import { createHarness } from '@/services/data/test-harness';
import en from '../../../i18n/en.json';
import ptBR from '../../../i18n/pt-BR.json';
import { ErrorBlock } from './ErrorBlock';
import { FileBlock } from './FileBlock';

const error = {
  type: 'error' as const,
  title: 'No trace',
  detail: 'Rate limited',
  retryable: true,
};

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

it('offers Retry only where the answer can run again, and never says that it worked', async () => {
  const { rerender } = render(<ErrorBlock block={error} />);
  expect(screen.queryByRole('button')).toBeNull();
  let answer: (value: boolean) => void = () => undefined;
  const onRetry = vi.fn(() => new Promise<boolean>((done) => (answer = done)));
  rerender(<ErrorBlock block={error} onRetry={onRetry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(onRetry).toHaveBeenCalledOnce();
  answer(false);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled());
  expect(screen.getByRole('alert')).toHaveTextContent('No trace');
  rerender(<ErrorBlock block={{ ...error, retryable: false }} onRetry={onRetry} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('L06 §5.11, L07 §6: says the error in the language of the reader, and names the largest parts', () => {
  const params = { categories: 'tools,system,skills', tokens: 90_000, limit: 100_000 };
  const code = 'context.prefix_too_large';
  const block = { ...error, title: '', detail: '', code, message: { key: code, params } };
  render(<ErrorBlock block={block} />);
  expect(screen.getByRole('alert')).toHaveTextContent(
    "The agent's instructions and tools do not fit in the model's context." +
      'The largest parts: Tool definitions, System prompt, and Skills.',
  );
});

it('names a file without bytes and offers nothing for it', () => {
  const block = { type: 'file' as const, name: 'old.pdf', sizeBytes: 10, mime: 'application/pdf' };
  render(<FileBlock block={block} />);
  expect(screen.getByText('old.pdf')).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
});

it('opens the bytes of a file that an agent showed', async () => {
  const { core, layer } = createHarness();
  const blobId = `blb_${'ab'.repeat(32)}` as const;
  const bytes = new TextEncoder().encode('<b>As it was</b>');
  const file = { name: 'notes.html', mime: 'text/html', blobId };
  core.state.files.store({ ...file, bytes }, 'msg');
  render(
    <DataLayerProvider layer={layer}>
      <FileBlock block={{ type: 'file', ...file, sizeBytes: bytes.length }} />
    </DataLayerProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open notes.html' }));
  const dialog = await screen.findByRole('dialog', { name: 'notes.html' });
  // Shown as text, never as a page.
  await waitFor(() => expect(dialog).toHaveTextContent('<b>As it was</b>'));
});
