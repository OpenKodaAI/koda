import { KodaError } from '@koda/contracts/errors';
import type * as Services from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import pt from '../../i18n/pt-BR.json';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { McpEditor } from './McpEditor';
import { McpConsent } from './McpConsent';
import { emptyDraft } from '../../lib/mcp';
import { runCommand } from '@/services';

vi.mock('@/services', async (importOriginal) => ({
  ...(await importOriginal<typeof Services>()),
  runCommand: vi.fn(),
  useConnection: () => ({ state: 'ready', capabilities: null }),
  useQuery: (name: string) => ({
    status: 'ready',
    data:
      name === 'hosts.list'
        ? []
        : {
            sandbox: [
              {
                target: 'local',
                status: 'unavailable',
                reasonKey: 'guardrails.sandbox.reason.userns_restricted',
              },
            ],
          },
  }),
}));

initI18n({ integrations: { en, 'pt-BR': pt } }, 'en');
beforeEach(() => {
  vi.mocked(runCommand).mockReset();
});
const summary = {
  endpoint: 'cmd',
  envKeys: ['TOKEN'],
  sandboxed: false,
  sandboxHosts: [],
  appOrigins: [],
  statements: [],
  files: [],
};
const hash = 'a'.repeat(64);
const formId = 'sfm_' + '0'.repeat(26);

it('L15 AC 31, 37, 43: shows the sandbox reason, clears secrets and tests only the confirmed hash', async () => {
  const run = vi.mocked(runCommand);
  run
    .mockResolvedValueOnce({ requestId: formId })
    .mockResolvedValueOnce({ ok: true, refs: {} })
    .mockResolvedValueOnce({ needsConsent: true, consentSummary: summary, configHash: hash })
    .mockResolvedValueOnce({ ok: true, tools: [], latencyMs: 10, protocolVersion: 'test' });
  render(<McpEditor initial={{ ...emptyDraft(), name: 'db', command: 'cmd' }} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
  expect(await screen.findByText(/does not allow the user namespaces/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Variable 1 name'), { target: { value: 'TOKEN' } });
  const input = screen.getByLabelText('Variable 1 value');
  fireEvent.input(input, { target: { value: 'FAKE_CANARY' } });
  fireEvent.click(screen.getByText('Test connection'));
  await screen.findByText('Allow one test');
  expect(input).toHaveValue('');
  expect(run.mock.calls[1]).toEqual([
    'secrets.submitRequested',
    { requestId: formId, value: 'FAKE_CANARY' },
  ]);
  expect(run.mock.calls[2]).toEqual([
    'mcp.testDraft',
    { draft: expect.objectContaining({ env: [{ key: 'TOKEN', secretFormId: formId }] }) },
  ]);
  fireEvent.click(screen.getByText('Allow one test'));
  await waitFor(() =>
    expect(run.mock.calls[3]).toEqual([
      'mcp.testDraft',
      {
        confirmedHash: hash,
        draft: expect.objectContaining({ env: [{ key: 'TOKEN', secretFormId: formId }] }),
      },
    ]),
  );
  expect(JSON.stringify(run.mock.calls.slice(2))).not.toContain('FAKE_CANARY');
});

it('R5667: a failed test shows what the server wrote last', async () => {
  vi.mocked(runCommand).mockResolvedValueOnce({
    ok: false,
    error: new KodaError('mcp.spawn_failed').toJSON(),
    logTail: ['starting', "Error: Cannot find module 'zod'"],
  });
  render(<McpEditor initial={{ ...emptyDraft(), name: 'db', command: 'cmd' }} onClose={vi.fn()} />);
  fireEvent.click(screen.getByText('Test connection'));
  const said = await screen.findByRole('region', { name: "The server's last lines" });
  expect(said).toHaveTextContent("starting Error: Cannot find module 'zod'");
});

it('L15 AC 43: editing after consent discards the previous confirmation', async () => {
  const run = vi.mocked(runCommand);
  run
    .mockClear()
    .mockResolvedValueOnce({ needsConsent: true, consentSummary: summary, configHash: hash })
    .mockRejectedValueOnce(new Error('fixture'));
  render(<McpEditor initial={{ ...emptyDraft(), name: 'db', command: 'cmd' }} onClose={vi.fn()} />);
  fireEvent.click(screen.getByText('Test connection'));
  await screen.findByText('Allow one test');
  fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'new' } });
  fireEvent.click(screen.getByText('Test connection'));
  await screen.findByRole('alert');
  expect(run.mock.calls[1]?.[1]).not.toHaveProperty('confirmedHash');
});

it('L15 AC 37: header and URL values go only to their own forms on create', async () => {
  const run = vi.mocked(runCommand);
  const secondId = 'sfm_' + '1'.repeat(26);
  const close = vi.fn();
  run
    .mockClear()
    .mockResolvedValueOnce({ requestId: formId })
    .mockResolvedValueOnce({ ok: true, refs: {} })
    .mockResolvedValueOnce({ requestId: secondId })
    .mockResolvedValueOnce({ ok: true, refs: {} })
    .mockResolvedValueOnce({ ok: true });
  render(
    <McpEditor
      initial={{
        ...emptyDraft(),
        name: 'db',
        transport: 'http',
        secretUrl: true,
        authKind: 'headers',
        headers: [{ id: 0, key: 'X-Key', set: false }],
      }}
      onClose={close}
    />,
  );
  fireEvent.input(screen.getByLabelText('URL'), {
    target: { value: 'https://fixture.invalid/?k=CANARY' },
  });
  fireEvent.input(screen.getByLabelText('Secret 1'), { target: { value: 'CANARY' } });
  fireEvent.click(screen.getByText('Add server'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(run.mock.calls[4]).toEqual([
    'mcp.createServer',
    {
      name: 'db',
      scope: { kind: 'workspace' },
      transport: 'http',
      urlFormId: formId,
      authKind: 'headers',
      headers: [{ name: 'X-Key', secretFormId: secondId }],
      appOrigins: [],
      autoAcceptToolChanges: false,
      callTimeoutMs: 120_000,
      idleStopMs: 900_000,
      concurrency: 8,
    },
  ]);
});

it('L15 AC 4, 37: leaves set values masked until Replace and binds replacement to this server', async () => {
  const id = 'mcp_' + '0'.repeat(26);
  const close = vi.fn();
  const run = vi.mocked(runCommand);
  run
    .mockResolvedValueOnce({ requestId: formId })
    .mockResolvedValueOnce({ ok: true, refs: {} })
    .mockResolvedValueOnce({ ok: true });
  render(
    <McpEditor
      initial={{
        ...emptyDraft(),
        name: 'db',
        command: 'db',
        env: [{ id: 0, key: 'LOGIN', set: true }],
      }}
      expectedConfigHash={hash}
      serverId={id}
      onClose={close}
    />,
  );
  expect(screen.queryByLabelText('Variable 1 value')).toBeNull();
  fireEvent.click(screen.getByText('Replace'));
  const field = screen.getByLabelText('Variable 1 value');
  expect(field).toHaveValue('');
  fireEvent.input(field, { target: { value: 'CANARY' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(run.mock.calls[0]?.[1]).toMatchObject({ target: { kind: 'mcp', id } });
  expect(run.mock.calls[2]).toEqual([
    'mcp.updateServer',
    {
      id,
      expectedConfigHash: hash,
      patch: expect.objectContaining({ env: [{ key: 'LOGIN', secretFormId: formId }] }),
    },
  ]);
  expect(field).toHaveValue('');
});

it('L15 AC 4: clearing the working directory saves the default', async () => {
  const id = 'mcp_' + '0'.repeat(26);
  const close = vi.fn();
  const run = vi.mocked(runCommand).mockResolvedValueOnce({ ok: true });
  render(
    <McpEditor
      initial={{ ...emptyDraft(), name: 'db', command: 'db', cwd: '/previous' }}
      expectedConfigHash={hash}
      serverId={id}
      onClose={close}
    />,
  );
  fireEvent.change(screen.getByDisplayValue('/previous'), { target: { value: '' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(run).toHaveBeenCalledWith('mcp.updateServer', {
    id,
    expectedConfigHash: hash,
    patch: expect.objectContaining({ cwd: null }),
  });
});

it('L15 §5.2: shows the reviewed dependency count and approved sign-in origins', () => {
  const review = {
    ...summary,
    lockedDependencies: 12,
    authOrigins: ['https://approved.example.test'],
  };
  const { rerender } = render(<McpConsent summary={review} />);
  expect(screen.queryByText('12')).toBeVisible();
  expect(screen.queryByText('https://approved.example.test')).toBeVisible();
  rerender(<McpConsent summary={{ ...summary, lockedDependencies: 0 }} />);
  expect(screen.getByText('0')).toBeVisible();
  rerender(<McpConsent summary={summary} />);
  expect(screen.queryByText('0')).not.toBeInTheDocument();
});
