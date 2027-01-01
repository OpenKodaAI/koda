import { it, expect, vi, afterEach } from 'vitest';
import { createMockCore } from '..';
import { installCrypto } from '../context/test-files';
installCrypto();
afterEach(() => vi.useRealTimers());

it('L15 AC 22 and L15 AC 27 expire a preview and an issuer review without a successful callback', async () => {
  vi.useFakeTimers();
  const core = createMockCore({ params: new URLSearchParams('seed=empty') });
  try {
    const { mcp } = core.client;
    const draft = {
      name: 'offline',
      scope: { kind: 'workspace' },
      transport: 'http',
      url: 'https://fixture.invalid/mcp',
    } as const;
    const {
      value: { id, configHash },
    } = await mcp.createServer(draft);
    await mcp.consent({ id, configHash });
    const {
      value: { toolsHash },
    } = await mcp.previewTools({ id });
    const { value: oauth } = await mcp.createServer({
      ...draft,
      name: 'secure',
      authKind: 'oauth',
    });
    await mcp.consent({ id: oauth.id, configHash: oauth.configHash });
    const { value: flow } = await mcp.startAuth({ serverId: oauth.id });
    await expect(mcp.provideAuthClient({ ...flow, clientId: 'public' })).rejects.toMatchObject({
      code: 'mcp.oauth_state_mismatch',
    });
    await expect(core.connect().mcp.confirmAuthIssuer(flow)).rejects.toMatchObject({
      code: 'mcp.oauth_flow_not_found',
    });
    const stream = await mcp.authFlow(flow);
    const reader = stream[Symbol.asyncIterator]();
    expect((await reader.next()).value).toMatchObject({ type: 'items', cursor: 2 });
    vi.advanceTimersByTime(600000);
    await expect(mcp.setEnabled({ id, enabled: true, toolsHash })).rejects.toMatchObject({
      code: 'mcp.hash_stale',
    });
    expect((await reader.next()).value).toMatchObject({
      type: 'items',
      items: [{ state: 'timed-out' }],
      cursor: 3,
    });
    expect((await reader.next()).value).toMatchObject({ type: 'end', reason: 'completed' });
    await reader.return?.();
    expect(core.feed.activeStreams).toBe(0);
  } finally {
    core.dispose();
  }
});

it('L15 AC 19 binds import decisions to the latest scan and consumes them once', async () => {
  const core = createMockCore({ params: new URLSearchParams('seed=empty&live=off') });
  try {
    const { mcp } = core.client;
    const [first] = await mcp.scanImports({});
    const [second] = await mcp.scanImports({});
    if (!first || !second) throw new Error('Missing candidates');
    const apply = (id: string) =>
      mcp.applyImport({ candidates: [{ id, include: true, importSecrets: false }] });
    await expect(apply(first.id)).rejects.toMatchObject({ code: 'mcp.import_parse_failed' });
    const [current] = await mcp.scanImports({});
    if (!current) throw new Error('Missing candidate');
    expect((await apply(current.id)).value[0]?.enabled).toBe(false);
    await expect(apply(current.id)).rejects.toMatchObject({ code: 'mcp.import_parse_failed' });
  } finally {
    core.dispose();
  }
});

const reviewed = {
  name: 'coastal',
  transport: 'stdio',
  scope: { kind: 'workspace' },
  launch: { kind: 'binary', command: 'atlas' },
  cwd: '/atlas',
} as const;

it('L15 AC 4: the mock treats transport changes and cwd resets like the desktop', async ({
  onTestFinished,
}) => {
  const core = createMockCore({ params: new URLSearchParams('seed=empty') });
  onTestFinished(core.dispose);
  const m = core.client.mcp;
  const {
    value: { id },
  } = await m.createServer(reviewed);
  const previous = await m.getServer({ id });
  const clear = await m.updateServer({ id, patch: { cwd: null } }).catch(() => null);
  await expect(
    m.updateServer({ id, expectedConfigHash: previous.configHash, patch: { cwd: reviewed.cwd } }),
  ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect((await m.getServer({ id })).config.cwd).toBeUndefined();
  const swapped = await m
    .updateServer({ id, patch: { transport: 'http', url: 'https://example.invalid/mcp' } })
    .catch(() => null);
  expect(clear?.value.consentSummary?.cwd).toBeUndefined();
  expect(clear).not.toBeNull();
  expect(swapped?.value.transport).toBe('http');
  expect((await m.getServer({ id })).config.launch).toBeUndefined();
  await m.updateServer({ id, patch: reviewed });
  expect((await m.getServer({ id })).config.url).toBeUndefined();
});
it('L15 §9: the mock shows only approved enabled tools in server summaries', async ({
  onTestFinished,
}) => {
  const core = createMockCore({ params: new URLSearchParams('seed=empty') });
  onTestFinished(core.dispose);
  const m = core.client.mcp;
  const {
    value: { id, configHash },
  } = await m.createServer(reviewed);
  await m.consent({ id, configHash });
  const {
    value: { tools, toolsHash },
  } = await m.previewTools({ id });
  await m.setEnabled({ id, enabled: true, toolsHash });
  const name = tools[0]!.name;
  await m.setToolEnabled({ serverId: id, name, enabled: false });
  const view = await m.getServer({ id });
  expect(view.tools).not.toContain(name);
  expect(view.toolCount).toBe(tools.length - 1);
  expect((await m.listTools({ serverId: id })).tools).toHaveLength(tools.length);
});
it('L15 §5.2: command previews identify the package manager and selected executable', async ({
  onTestFinished,
}) => {
  const core = createMockCore({ params: new URLSearchParams('seed=empty') });
  onTestFinished(core.dispose);
  const digest = 'sha256:' + 'b'.repeat(64);
  const review = await core.client.mcp.testDraft({
    draft: { ...reviewed, launch: { kind: 'oci', name: 'atlas', digest }, args: [] },
  });
  expect(review.value).toMatchObject({
    consentSummary: { endpoint: 'docker atlas@sha256:bbbbbbbbbbbb', integrity: digest },
  });
  for (const kind of ['npm', 'pypi'] as const) {
    const { value } = await core.client.mcp.testDraft({
      draft: { ...reviewed, launch: { kind, name: 'atlas', version: '1.1.1', bin: 'coast' } },
    });
    expect(value).toMatchObject({
      needsConsent: true,
      consentSummary: { endpoint: expect.stringContaining('coast') },
    });
    if ('consentSummary' in value)
      expect(value.consentSummary.endpoint).toContain(kind === 'npm' ? 'npm:' : 'uvx ');
  }
});
