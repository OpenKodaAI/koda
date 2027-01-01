import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import { procedureMeta } from '../rpc';
import {
  AutomationIntakeV1Schema,
  blobsOfBundle,
  ClientHelloFrameSchema,
  CredentialRefSchema,
  desktopServesContract,
  homeContract,
  hostlinkContract,
  hostServesContract,
  InstallDesiredV1Schema,
  linkMeta,
  linkTimeoutMs,
  MirroredUsageRowSchema,
  RunBundleV1Schema,
  RunTemplateV1Schema,
  type LinkPath,
} from '.';
import { runBundle } from './bundle-fixture';

const ULID = '01JF0000000000000000000000';
const id = <P extends string>(prefix: P) => `${prefix}_${ULID}` as const;
const HASH = 'a'.repeat(64);

function pathsOf(router: object, prefix = ''): string[] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (isContractProcedure(value)) return [path];
    return typeof value === 'object' && value !== null ? pathsOf(value, path) : [];
  });
}
const accepts = (procedure: unknown, value: unknown) =>
  (procedure as { '~orpc': { inputSchema: { safeParse(v: unknown): { success: boolean } } } })[
    '~orpc'
  ].inputSchema.safeParse(value).success;

describe('the link of two Cores (L24b §3.2)', () => {
  it('has a metadata row for each call and no other', () => {
    const paths = [...pathsOf(hostServesContract), ...pathsOf(desktopServesContract)];
    expect(paths.sort()).toEqual(Object.keys(linkMeta).sort());
    expect(paths.filter((path) => path.startsWith('home.'))).toHaveLength(10);
  });

  it('is no part of the contract of a client', () => {
    const client = Object.keys(procedureMeta);
    expect(client.filter((path) => /^(hostlink|home)\./.test(path))).toEqual([]);
  });

  it('waits 30 s for an answer, except where a person or a page decides', () => {
    const own = (Object.keys(linkMeta) as LinkPath[]).filter(
      (path) => linkTimeoutMs(path) !== 30_000,
    );
    expect(own.sort()).toEqual([
      'home.mcp.call',
      'home.vault.requestFill',
      'hostlink.computer.screencast',
      'hostlink.deferred.flush',
      'hostlink.sessions.watch',
    ]);
  });
});

describe('challenge frames (L24b §5.14)', () => {
  it('takes 32 random bytes and refuses anything more', () => {
    const hello = { v: 1, role: 'client', nonceC: 'A'.repeat(43) };
    expect(ClientHelloFrameSchema.safeParse(hello).success).toBe(true);
    expect(ClientHelloFrameSchema.safeParse({ ...hello, nonceC: 'A'.repeat(42) }).success).toBe(
      false,
    );
    expect(ClientHelloFrameSchema.safeParse({ ...hello, key: 'K' }).success).toBe(false);
    expect(ClientHelloFrameSchema.safeParse({ ...hello, role: 'server' }).success).toBe(false);
  });
});

describe('what a host is told (L24b §5.10, §5.15)', () => {
  const usage = {
    id: id('use'),
    at: 2,
    startedAt: 1,
    idempotencyKey: `${id('run')}:1:0:sonnet:0`,
    purpose: 'chat',
    runtime: 'native',
    source: 'api',
    providerId: null,
    credentialId: null,
    providerBrand: 'anthropic',
    providerLabel: 'Anthropic',
    modelId: `${id('prv')}:sonnet`,
    modelSlug: 'sonnet',
    modelLabel: 'Sonnet',
    agentId: id('agt'),
    conversationId: null,
    sessionId: null,
    runId: id('run'),
    stepId: null,
    parentRunId: null,
    rootRunId: null,
    taskId: null,
    automationId: null,
    automationRunId: null,
    projectId: null,
    fallbackHop: 0,
    calls: 1,
    inputTokens: 10,
    cacheReadTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    outputTokens: 5,
    reasoningTokens: 0,
    audioInTokens: 0,
    audioOutTokens: 0,
    imageCount: 0,
    toolFees: {},
    costSource: 'computed',
    costMicro: 12,
    priceRuleId: null,
    priceRuleVersion: null,
    priceTier: null,
    estimated: false,
    estimateReason: null,
    status: 'ok',
    errorCode: null,
    latencyMs: null,
    ttftMs: null,
  };

  it('names a credential and never carries one', () => {
    for (const ref of [`secret://${id('sec')}`, 'git:github.com', `integration:${id('acc')}`])
      expect(CredentialRefSchema.safeParse(ref).success, ref).toBe(true);
    for (const value of ['sk-live-0123456789', 'Bearer abc', `secret://${id('run')}`, 'git:a b'])
      expect(CredentialRefSchema.safeParse(value).success, value).toBe(false);
  });

  it('a bundle is complete and has no field for a secret', () => {
    expect(RunBundleV1Schema.parse(runBundle())).toEqual(runBundle());
    const { run: _run, session: _session, ...template } = runBundle();
    expect(RunTemplateV1Schema.parse(template)).toEqual(template);
    expect(RunBundleV1Schema.safeParse({ ...runBundle(), token: 'x' }).success).toBe(false);
    const [declared] = runBundle().credentialRefs;
    const valued = { ...runBundle(), credentialRefs: [{ ...declared, value: 'sk-live' }] };
    expect(RunBundleV1Schema.safeParse(valued).success).toBe(false);
  });

  it('a bundle of a worker names its caller and its root', () => {
    const accepts = (worker: object) => {
      const bundle = runBundle();
      return RunBundleV1Schema.safeParse({ ...bundle, run: { ...bundle.run, worker } }).success;
    };
    const { worker } = runBundle().run;
    // A run that a person started has none.
    expect(worker).toBeUndefined();
    const whole = {
      parentRunId: id('run'),
      rootRunId: id('run'),
      callId: 'call_0123456789abcdef',
      depth: 1,
      chainDepth: 0,
    };
    expect(accepts(whole)).toBe(true);
    const { rootRunId: _root, ...noRoot } = whole;
    expect(accepts(noRoot)).toBe(false);
    // A worker is never its own root, and a call has a name that can be repeated.
    expect(accepts({ ...whole, depth: 0 })).toBe(false);
    expect(accepts({ ...whole, callId: 'short' })).toBe(false);
  });

  it('a bundle declares each credential that it uses', () => {
    const issues = (bundle: object) =>
      RunBundleV1Schema.safeParse(bundle).error?.issues.map(({ path }) => path.join('.')) ?? [];
    expect(issues(runBundle({ credentialRefs: [] }))).toEqual(['credentialRefs']);
    const { tools } = runBundle();
    const env = [{ key: 'TOKEN', ref: 'mcp-env:other' as const }];
    expect(issues(runBundle({ tools: { ...tools, env } }))).toEqual(['credentialRefs']);
    const server = {
      id: id('mcp'),
      name: 'notes',
      launch: { kind: 'binary' as const, command: 'notes' },
      args: ['--token', { ref: 'mcp-env:arg' }],
      env: [],
      pins: { files: [], lock: `blb_${HASH}` as const },
      ...{ sandbox: true, sandboxHosts: [], runInstallScripts: false },
      ...{ idleStopMs: 0, concurrency: 8, callTimeoutMs: 30_000 },
    };
    const served = runBundle({ tools: { ...tools, mcpServers: [server] } });
    expect(issues(served)).toEqual(['credentialRefs']);
    // The lock of a server is on the host before the run.
    expect(blobsOfBundle(served)).toContain(`blb_${HASH}`);
    const account = {
      ...{ integrationId: 'gitlab', accountId: id('acc'), label: 'Ana', externalId: '7' },
      ...{ method: 0, via: 'host' as const },
      credentials: [{ field: 'token', ref: 'integration:other' as const }],
    };
    expect(issues(runBundle({ tools: { ...tools, accounts: [account] } }))).toEqual([
      'credentialRefs',
    ]);
  });

  it('a tool that runs on the host names a server that starts there', () => {
    const { tools } = runBundle();
    const fits = (via: 'host' | 'home') =>
      RunBundleV1Schema.safeParse(
        runBundle({
          tools: {
            ...tools,
            mcpTools: [{ serverId: id('mcp'), name: 'read', definition: '{}', raised: [], via }],
          },
        }),
      ).success;
    expect(fits('home')).toBe(true);
    expect(fits('host')).toBe(false);
  });

  it('a model that the host cannot use is not one of its models', () => {
    const [model] = runBundle().models;
    const other = `prv_${id('prv').slice(4)}:other` as const;
    const fits = (blockedModels: string[]) =>
      RunBundleV1Schema.safeParse({ ...runBundle(), blockedModels }).success;
    expect(fits([other])).toBe(true);
    expect(fits([model!.modelId])).toBe(false);
    expect(fits(Array.from({ length: 9 }, (_, i) => `${other}${i}`))).toBe(false);
  });

  it('a tool of an account stays at the desktop, and the run was given that account', () => {
    const { tools, home } = runBundle();
    const accountId = id('acc');
    const account = {
      ...{ integrationId: 'gitlab', accountId, label: '', externalId: '7' },
      ...{ method: 0, via: 'home' as const, credentials: [] },
    };
    const entry = {
      serverId: accountId,
      name: 'gitlab__list_issues',
      definition: '{}',
      raised: [],
    };
    const fits = (via: 'host' | 'home', accounts: object[], mcp: object[] = []) =>
      RunBundleV1Schema.safeParse({
        ...runBundle(),
        tools: { ...tools, accounts, mcpTools: [{ ...entry, via }] },
        home: { ...home, mcp },
      }).success;
    expect(fits('home', [account])).toBe(true);
    expect(fits('home', [], [{ serverId: accountId, tools: [entry.name] }])).toBe(true);
    expect(fits('host', [account])).toBe(false);
    expect(fits('home', [])).toBe(false);
    expect(fits('home', [{ ...account, accountId: account.accountId.replace(/.$/, 'Z') }])).toBe(
      false,
    );
  });

  it('the address of an account carries no name and no password', () => {
    const { tools } = runBundle();
    const fits = (baseUrl: string) =>
      RunBundleV1Schema.safeParse(
        runBundle({
          tools: {
            ...tools,
            accounts: [
              {
                ...{ integrationId: 'gitlab', accountId: id('acc'), label: '', externalId: '7' },
                ...{ method: 0, via: 'home', credentials: [], baseUrl },
              },
            ],
          },
        }),
      ).success;
    expect(fits('https://git.example.com/a@b')).toBe(true);
    expect(fits('https://ana:pw@git.example.com')).toBe(false);
  });

  it('a skill stays in its folder and a run in its own', () => {
    const skill = (path: string) => ({
      id: id('skl'),
      name: 'notes',
      title: 'Notes',
      description: 'Keeps notes of a talk',
      tools: [],
      version: 1,
      scope: 'library' as const,
      trusted: false,
      instructions: `blb_${HASH}` as const,
      files: [
        {
          path,
          blobId: `blb_${HASH}` as const,
          sizeBytes: 1,
          executable: false,
          script: true,
        },
      ],
    });
    const fits = (path: string) =>
      RunBundleV1Schema.safeParse(runBundle({ skills: [skill(path)] })).success;
    expect(fits('scripts/run.py')).toBe(true);
    for (const path of ['../run.py', 'a/../../b', '/etc/passwd', 'C:\\x', 'a\\..\\b', 'a\0b'])
      expect(fits(path), path).toBe(false);
    const checkout = { folder: '/w/a', project: '/w', gitConfigHash: HASH, coAuthor: true };
    const works = (patch: object) =>
      RunBundleV1Schema.safeParse(runBundle({ checkout: { ...checkout, ...patch } })).success;
    expect(works({})).toBe(true);
    expect(works({ folder: 'a\0b' })).toBe(false);
    expect(works({ gitConfigHash: 'none' })).toBe(false);
  });

  it('gives only a filled sign-in a life and a call', () => {
    const send = (item: object) =>
      accepts(hostlinkContract.runs.credentials, {
        runId: id('run'),
        credentials: [{ ref: `secret://${id('sec')}`, value: 'v', ...item }],
      });
    const fillCallId = 'call-0123456789ab';
    expect(send({ kind: 'provider' })).toBe(true);
    expect(send({ kind: 'provider', ttlMs: 30_000, fillCallId })).toBe(false);
    expect(send({ kind: 'vault-fill', ttlMs: 30_000, fillCallId })).toBe(true);
    expect(send({ kind: 'vault-fill' })).toBe(false);
    expect(send({ kind: 'vault-fill', ttlMs: 30_001, fillCallId })).toBe(false);
  });

  it('keeps a filled sign-in out of the vault of the host', () => {
    const put = (kind: string) =>
      accepts(hostlinkContract.vault.put, {
        ref: `secret://${id('sec')}`,
        kind,
        value: 'v',
        scope: [id('aut')],
      });
    expect(put('provider')).toBe(true);
    expect(put('vault-fill')).toBe(false);
  });

  it('takes a ledger row only with a key of its own run and sane counts', () => {
    expect(MirroredUsageRowSchema.safeParse(usage).success).toBe(true);
    const bad = (patch: object) => MirroredUsageRowSchema.safeParse({ ...usage, ...patch }).success;
    expect(bad({ idempotencyKey: `run_${'Z'.repeat(26)}:1` })).toBe(false);
    expect(bad({ inputTokens: 1_000_000_001 })).toBe(false);
    expect(bad({ outputTokens: -1 })).toBe(false);
    expect(bad({ origin: 'local' })).toBe(false);
    expect(bad({ hostId: id('hst') })).toBe(false);
  });
});

describe('the room of a host (L24b §5.18.1)', () => {
  const device = {
    deviceId: id('dev'),
    publicKey: 'A'.repeat(43),
    name: 'Phone',
    scopes: ['read', 'approve'],
    expiresAt: 1,
  };
  const set = (patch: object) =>
    accepts(hostlinkContract.deviceRoom.set, {
      enabled: true,
      rev: 1,
      relayUrl: 'https://relay.example.org',
      devices: [device],
      ...patch,
    });

  it('takes a list of devices with the two scopes and an end', () => {
    expect(set({})).toBe(true);
    for (const scope of ['chat', 'manage', 'observe'])
      expect(set({ devices: [{ ...device, scopes: ['read', scope] }] }), scope).toBe(false);
    expect(set({ devices: [{ ...device, expiresAt: null }] })).toBe(false);
    expect(set({ relayUrl: 'http://relay.example.org' })).toBe(false);
    expect(set({ relayUrl: null })).toBe(false);
  });

  it('leaves nothing behind when it is off', () => {
    expect(set({ enabled: false })).toBe(false);
    expect(set({ enabled: false, relayUrl: null, devices: [] })).toBe(true);
  });

  it('gives a host the hash of a code and never the code', () => {
    const open = { pairingId: id('pai'), tokenHash: 'B'.repeat(43), expiresAt: 1 };
    expect(accepts(hostlinkContract.deviceRoom.openPairing, open)).toBe(true);
    expect(accepts(hostlinkContract.deviceRoom.openPairing, { ...open, token: 'x' })).toBe(false);
  });
});

describe('what a host may ask and answer', () => {
  it('a call to the desktop names its run, its root and its own id', () => {
    const call = {
      rootRunId: id('run'),
      runId: id('run'),
      callId: 'call-0123456789ab',
      tool: 'task_update',
      input: { title: 'a' },
    };
    expect(accepts(homeContract.tasks.call, call)).toBe(true);
    expect(accepts(homeContract.tasks.call, { ...call, callId: 'short' })).toBe(false);
    expect(accepts(homeContract.tasks.call, { ...call, principal: 'local-desktop' })).toBe(false);
    const replay = {
      ...{ seq: 1, recordedAt: 1, taint: 'tainted', sources: [{ kind: 'url', ref: 'x.example' }] },
      ...{ instructionSource: 'owner', unattended: true, mode: 'ask', chainDepth: 0 },
    };
    expect(accepts(homeContract.tasks.call, { ...call, replay })).toBe(true);
    for (const lost of ['seq', 'sources', 'unattended'])
      expect(
        accepts(homeContract.tasks.call, { ...call, replay: { ...replay, [lost]: undefined } }),
        lost,
      ).toBe(false);
    // Its own decision goes along to be shown and stays beside the input.
    expect(
      accepts(homeContract.mcp.call, { ...call, serverId: id('mcp'), hostDecision: undefined }),
    ).toBe(false);
  });

  it('an install says what it should be and up to when', () => {
    const desired = {
      installId: ULID,
      automationId: id('aut'),
      generation: 1,
      desired: 'installed',
      rev: 1,
      templateSha256: HASH,
      resumeAfter: null,
      leaseUntil: null,
    };
    expect(InstallDesiredV1Schema.safeParse(desired).success).toBe(true);
    expect(InstallDesiredV1Schema.safeParse({ ...desired, generation: 0 }).success).toBe(false);
    expect(InstallDesiredV1Schema.safeParse({ ...desired, desired: 'running' }).success).toBe(
      false,
    );
  });

  it('hands back what was handled in the form of its source', () => {
    const source = { source: 'linear', accountId: id('acc'), at: 1 };
    const intake = {
      automationId: id('aut'),
      lastScheduledAt: null,
      handled: [
        { form: 'key', ...source, dedupKey: 'issue:1:state:2' },
        { form: 'value', ...source, itemId: '1', field: 'state', toValue: 'done' },
        { form: 'delivery', deliveryId: 'd-1', outcome: 'filtered', at: 1 },
      ],
      cursors: [
        {
          source: 'linear',
          accountId: id('acc'),
          resource: 'issues',
          cursor: null,
          vendorVersions: {},
        },
      ],
      firedThrough: 1,
    };
    expect(AutomationIntakeV1Schema.safeParse(intake).success).toBe(true);
    const mixed = { ...intake, handled: [{ form: 'value', ...source, dedupKey: 'x' }] };
    expect(AutomationIntakeV1Schema.safeParse(mixed).success).toBe(false);
  });
});
