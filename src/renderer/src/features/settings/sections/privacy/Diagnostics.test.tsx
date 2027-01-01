import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { OutputOf } from '@/services';
import { wrapClient } from '@/services/data/test-harness';
import { setupSection } from '../settings-test';
import { Diagnostics } from './Diagnostics';

type Status = OutputOf<'app.crashUploadStatus'>;
type Saved = OutputOf<'app.exportDiagnostics'>['value'];
const ADDRESS = 'https://key@sentry.example.com/1';

async function show(
  answers: { status?: Partial<Status>; saved?: Saved } = {},
  locale: 'en' | 'pt-BR' = 'en',
) {
  const exports: unknown[] = [];
  const h = await setupSection(
    {
      client: ({ client }) =>
        wrapClient(client, (path, call) => async (input, options) => {
          if (path === 'app.exportDiagnostics' && answers.saved) {
            exports.push(input);
            return { value: answers.saved, changeSeq: 1 };
          }
          const output = await call(input, options);
          return path === 'app.crashUploadStatus'
            ? { ...(output as Status), ...answers.status }
            : output;
        }),
    },
    locale,
  );
  const set = (key: string, value: string | boolean) =>
    h.core.state.settings.set(`diagnostics.crashUpload.${key}`, value);
  const mount = async () => {
    h.show(<Diagnostics />);
    return screen.findByRole('switch');
  };
  return { ...h, set, mount, exports };
}

describe('crash reports (L29 §5.9.2)', () => {
  it('L29 AC 16: are off, and go on only after a person saw what is sent and a whole report', async () => {
    const h = await show();
    const button = await h.mount();
    expect(button).not.toBeChecked();
    expect(screen.queryByText(/No report was sent/)).toBeNull();

    fireEvent.click(button);
    const dialog = within(await screen.findByRole('dialog', { name: 'Send crash reports?' }));
    expect(dialog.getAllByRole('listitem')).toHaveLength(6);
    expect(dialog.getByText(/never sends conversations/)).toBeVisible();
    const example = await dialog.findByText(/"core.internal"/);
    const { envelope } = await h.client.app.previewCrashEnvelope({});
    const item = JSON.parse(envelope.split('\n')[2] ?? '') as object;
    for (const name of Object.keys(item)) expect(example).toHaveTextContent(`"${name}"`);
    expect(h.callsTo('settings.set')).toHaveLength(0);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(h.callsTo('settings.set')).toHaveLength(0);
    expect(button).not.toBeChecked();
    await waitFor(() => expect(button).toHaveFocus());

    fireEvent.click(button);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send crash reports' }),
    );
    await waitFor(() => expect(button).toBeChecked());
    expect(h.callsTo('settings.set').map(({ input }) => input)).toMatchObject([
      { key: 'diagnostics.crashUpload.enabled', value: true },
    ]);
    expect(await screen.findByText(/There is no address yet/)).toBeVisible();

    // Turning it off asks nothing.
    fireEvent.click(button);
    await waitFor(() => expect(button).not.toBeChecked());
    expect(screen.queryByText(/There is no address yet/)).toBeNull();
  });

  it.each([
    [{ lastError: { status: 429 } }, 'Last send failed: the server answered 429.'],
    [{ lastError: { status: null } }, 'Last send failed: nobody answered.'],
    [{ queued: 1 }, '1 report waits to be sent.'],
    [{ queued: 3 }, '3 reports wait to be sent.'],
    [{}, 'No report was sent yet.'],
    [{ lastSentAt: '2026-12-01T10:00:00.000Z' }, /Last report sent/],
  ])('says how the last send went: %j', async (status, text) => {
    const h = await show({ status });
    h.set('enabled', true);
    h.set('endpoint', ADDRESS);
    await h.mount();
    expect(await screen.findByText('Reports go to sentry.example.com.')).toBeVisible();
    expect(await screen.findByText(text)).toBeVisible();
  });

  it('stores an address of a project, and refuses one that is not', async () => {
    const h = await show();
    await h.mount();
    const field = await screen.findByRole('textbox', { name: 'Address for crash reports' });
    fireEvent.change(field, { target: { value: 'http://key@sentry.example.com/1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not the address of a project');
    expect(h.callsTo('settings.set')).toHaveLength(0);
    fireEvent.change(field, { target: { value: ADDRESS } });
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
    await waitFor(() =>
      expect(h.callsTo('settings.set')[0]?.input).toMatchObject({
        key: 'diagnostics.crashUpload.endpoint',
        value: ADDRESS,
      }),
    );
  });

  it('names the address of the version while the field is empty', async () => {
    const h = await show({ status: { endpointHost: 'reports.example.org' } });
    await h.mount();
    expect(await screen.findByText(/Empty means reports.example.org/)).toBeVisible();
  });
});

describe('a copy for a bug report (L29 §5.9.1)', () => {
  const saved = { path: '/home/ana/koda-diagnostics-1.zip', files: ['about.json', 'perf.json'] };

  it('L29 AC 15: says what is in it, has no dumps unless they are ticked, and shows the files', async () => {
    const h = await show({ saved });
    await h.mount();
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Export diagnostics' }));
    const dumps = dialog.getByRole('checkbox', { name: /crash dumps/ });
    expect(dumps).not.toBeChecked();
    expect(dialog.getByText(/passwords, API keys and conversation text/)).toBeVisible();
    fireEvent.click(dialog.getByRole('button', { name: 'Choose folder' }));
    expect(await screen.findByText(saved.path)).toBeVisible();
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual(saved.files);
    expect(h.exports[0]).toMatchObject({
      destination: { pick: true },
      includeCrashDumps: false,
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0] ?? document.body);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /crash dumps/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    await waitFor(() =>
      expect(h.exports[1]).toMatchObject({
        includeCrashDumps: true,
      }),
    );
  });

  it('opens the folder of the crash reports', async () => {
    const h = await show();
    await h.mount();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() =>
      expect(h.callsTo('app.revealPath')[0]?.input).toMatchObject({ which: 'crashes' }),
    );
  });
});

it('L26 §5.6: has its texts in Portuguese', async () => {
  const h = await show({ status: { lastError: { status: null } } }, 'pt-BR');
  h.set('enabled', true);
  await h.mount();
  expect(await screen.findByText('O último envio falhou: ninguém respondeu.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'O que é enviado' }));
  expect(await screen.findByRole('dialog', { name: /relatório de falha/ })).toBeVisible();
});
