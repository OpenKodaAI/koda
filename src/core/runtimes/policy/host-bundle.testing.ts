import { expect, onTestFinished, vi } from 'vitest';
import type { Id } from '@koda/contracts/ids';
import { tempDir } from '../../kernel/testing';
import { createRuntimeInstalls } from '../install';
import { caller, fixture } from '../install/fixture';
import { registry } from '../install/registry';
import {
  createHostRuntimeDispatch,
  createRuntimePolicy,
  type PolicyFacts,
  type HostRuntimeRun,
} from './index';

/** This desktop, with a login of an agent program on a host that has a Core. */
export async function runtimePeer(
  t: Parameters<typeof fixture>[0] & { close(): void },
  agentId: Id<'agt'>,
  mediation: 'handler' | 'none' | 'helper' = 'handler',
  isolated = true,
) {
  const kind = mediation === 'helper' ? 'claude-cli' : 'codex';
  const dir = tempDir();
  const { deps, secrets } = await fixture(t, dir, vi.fn());
  const hostId = t.ids.next('hst');
  const directory = vi.fn((id: string) => '/host/runtimes/' + kind + '/' + id);
  const machine = {
    platform: 'linux',
    env: { HOME: '/host-private' },
    shell: '/bin/sh',
    executable: () => ({ path: '/host/bin/' + kind, stamp: 'verified' }),
    directory,
    remove: vi.fn(),
    scratch: () => ({ dir: '/host/scratch', close: vi.fn() }),
    probe: async () => ({ signedIn: true, account: 'fixture-account', models: 0, listing: [] }),
    run: async () => ({
      stdout: kind === 'claude-cli' ? '2.1.351 --permission-prompt-tool' : 'codex-cli 0.178.0',
      code: 0,
    }),
  };
  deps.spawner = { spawn: vi.fn() };
  deps.discovery = 'disabled';
  deps.remote = () => machine;
  deps.registry = structuredClone(registry);
  if (mediation !== 'helper') deps.registry.codex.mediation = mediation;
  const installs = createRuntimeInstalls(deps);
  onTestFinished(() => {
    installs.close();
    secrets.close();
    dir.cleanup();
    t.close();
    expect(deps.spawner.spawn).not.toHaveBeenCalled();
    expect(deps.terminals.spawnForSignIn).not.toHaveBeenCalled();
  });
  await installs.service.detect({ kind, hostId }, caller);
  await installs.service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);
  const {
    value: { credentialId },
  } = await installs.service.addLogin({ runtime: kind, hostId, isolated }, caller);
  const login = installs.facts(credentialId, hostId);
  const facts: PolicyFacts = {
    ...login,
    targetKey: hostId,
    agentId,
    mode: 'full-access',
    externalAcks: [],
  };
  const policy = createRuntimePolicy({
    ...deps,
    resolve: (target) => ({
      ...facts,
      targetKey: ('hostId' in target && target.hostId) || 'local',
    }),
    revoked: vi.fn(),
  });
  async function grant(target: Id<'hst'> | 'local' = hostId) {
    const { uncovered: rows = [] } = policy.view({
      ...facts,
      targetKey: target,
    }).fullAccess;
    const result = await policy.service.acknowledgeFullAccess(
      {
        target: target === 'local' ? { agentId } : { agentId, hostId: target },
        rows,
        ackVersion: facts.ackVersion,
      },
      caller,
    );
    return result.value.ackId;
  }
  const dispatch = createHostRuntimeDispatch({ installs, policy });
  const run: HostRuntimeRun = {
    ...{ agentId, hostId, credentialId },
    ...{ mode: 'full-access', externalAcks: [], caps: {} },
  };
  return {
    ...{ t, hostId, agentId, credentialId, directory, machine, installs, facts, policy, grant },
    rowMac: deps.rowMac,
    issue: (change: Partial<HostRuntimeRun> = {}) => dispatch({ ...run, ...change }),
  };
}
