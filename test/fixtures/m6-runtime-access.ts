import { onTestFinished, vi } from 'vitest';
import { migratedTestDb, seedSession } from '../../src/core/db/testing';
import { tempDir } from '../../src/core/kernel/testing';
import { providersHarness } from '../../src/core/providers/test-harness';
import { caller, fixture } from '../../src/core/runtimes/install/fixture';
import {
  createRuntimePolicy,
  type InstallFacts,
  type PolicyTarget,
  type PolicyFacts,
} from '../../src/core/runtimes';
import type { CliAccess } from '../../src/core/providers';

export async function accessFixture() {
  const t = migratedTestDb(),
    dir = tempDir();
  const { deps, secrets } = await fixture(t, dir, vi.fn());
  const { providers, net } = providersHarness(t);
  providers.start({ safeMode: false });
  onTestFinished(async () => {
    providers.stop();
    await providers.settled();
    secrets.close();
    dir.cleanup();
    t.close();
  });
  const connectionId = providers.directory.connections().find((c) => c.brand === 'openai')?.id;
  if (!connectionId) throw new Error('expected OpenAI seed');
  const { db, ids } = t;
  const add = (label: string) => {
    const id = ids.next('crd');
    db.conn
      .prepare(
        `insert into provider_credentials(id,connection_id,kind,label,runtime,config_dir,status,created_at,updated_at)
      values(?,?,'cli',?,'codex',?,'ok',0,0)`,
      )
      .run(id, connectionId, label, label === 'First' ? null : 'isolated-' + id);
    return id;
  };
  const primary = add('First'),
    second = add('Second');
  db.conn
    .prepare('update provider_connections set default_credential_id=? where id=?')
    .run(primary, connectionId);
  const cli: CliAccess = {
    probe: async () => ({
      signedIn: true,
      models: 1,
      listing: [{ slug: 'access-test', efforts: ['low', 'high'], defaultEffort: 'high' }],
    }),
    expired: vi.fn(),
    remove: vi.fn(),
    quota: async () => [],
    login: vi.fn(),
    addAgent: vi.fn(),
    bind: vi.fn(),
  };
  providers.attachCli(cli);
  await providers.facade.syncModels({ connectionId }, caller);
  const model = providers.directory.models(connectionId).find((m) => m.slug === 'access-test');
  if (!model) throw new Error('CLI model missing');
  const { conversationId, agentId, sessionId } = seedSession(db, ids);
  db.conn.prepare('update agents set model_id=? where id=?').run(model.id, agentId);
  db.conn
    .prepare(
      "update conversations set active_session_id=?,permission_mode='full-access' where id=?",
    )
    .run(sessionId, conversationId);
  const actual: InstallFacts = {
    runtime: 'codex',
    installation: 'codex',
    credentialId: primary,
    connectionId,
    hostId: null,
    version: '1.0.0',
    systemLogin: false,
    mediation: 'handler',
    sandboxed: true,
    bridge: true,
    unbridged: null,
    reportsUsage: true,
    ackVersion: 1,
    oneShot: true,
    effort: true,
    steer: true,
    revision: '1',
  };
  const facts = vi.fn((credentialId: string, hostId: string | null) => ({
    ...actual,
    credentialId,
    hostId,
  }));
  const pin = vi.fn((_agentId: string, _modelId: string): string | null => null);
  const signing = {
    effective: vi.fn((_table: string, _agentId: string) => ({
      perm_mode: 'ask',
      external_runtime_acks: '[]',
    })),
  };
  const enforcement = (resolve: (target: PolicyTarget) => PolicyFacts) =>
    createRuntimePolicy({
      ...deps,
      platform: process.platform,
      resolve,
      revoked: vi.fn(),
    });
  const request = {
    agentId,
    conversationId,
    sessionId,
    modelId: model.id,
    connectionId,
    mode: 'full-access' as const,
    unattended: false,
    external: false,
    device: false,
    tainted: false,
  };
  return {
    db,
    clock: t.clock,
    providers,
    net,
    request,
    actual,
    primary,
    second,
    facts,
    pin,
    signing,
    enforcement,
    ids,
  };
}
