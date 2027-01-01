import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeSshKey } from '../../../../../test/fake-ssh';
import { localClient } from '../../../../../test/fixtures/local-client';
import { realClock } from '../../../kernel';
import type { HostRecord } from '../../record';
import { createAttempts, type AttemptRequest } from '../attempt';
import type { CheckedKey } from '../trust';
import { createHostLink } from '../link';
import { createChannelPool } from '../pool';
import { systemDialer } from '../transport';

/** Links through the OpenSSH client of this computer, with a home folder of their own. */

const NOBODY = () => Promise.reject(new Error('no jump host'));

export function systemRig(dir: string, env: Record<string, string> = {}) {
  const home = join(dir, 'home');
  mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 });
  const file = (name: string, text: string) => {
    const path = join(home, '.ssh', name);
    writeFileSync(path, text, { mode: 0o600 });
    return path;
  };
  const pair = makeSshKey();
  const keyPath = file('test_key', pair.privateKey);
  const local = localClient({ HOME: home, ...env }, home);
  const secrets = new Map<string, string>();
  const attempts = createAttempts({
    clock: realClock,
    home,
    localUser: 'ada',
    env: () => env,
    platform: process.platform,
    dialer: systemDialer,
    proxy: local.client,
    system: { terminal: local.client.terminal, tmp: tmpdir() },
    secret(ref) {
      const value = secrets.get(ref);
      if (value === undefined) throw new Error('no secret');
      return value;
    },
  });
  const record = (values: Partial<HostRecord>): HostRecord => ({
    ...{ id: 'hst_system', name: 'box', hidden: false, address: null, port: 22, username: 'ada' },
    ...{ auth: 'key', keyPath, passphraseSecret: null, passwordSecret: null, jumpHostId: null },
    ...{ transport: 'system-ssh', alias: null, proxyCommandSha256: null, hostKey: null },
    ...{ linkBlock: null, lastError: null, keepConnected: false, platform: null },
    ...{ namespace: '01J0000000000000000000HOST', archivedAt: null, cleanupPending: false },
    ...values,
  });
  const trusted = (sha256: string, alg = 'ssh-ed25519') => ({ alg, sha256, confirmedAt: 1 });

  async function open(values: Partial<HostRecord>, request: Partial<AttemptRequest> = {}) {
    const { signal } = new AbortController();
    const host = record(values);
    const full = { signal, through: NOBODY, ...request };
    const plan = await attempts.plan(host);
    const first = await attempts.open(plan, full);
    const pool = createChannelPool({
      first,
      clock: realClock,
      more: () => attempts.again(plan, first.key, full),
      onUse: () => undefined,
    });
    const { id: hostId, namespace } = host;
    const link = createHostLink({ hostId, namespace, platform: 'posix', first, pool });
    return { link, first, end: pool.end };
  }
  const shown: { key: CheckedKey; verdict: string }[] = [];
  return {
    ...{ home, file, pair, keyPath, secrets, attempts, record, trusted, open, local, shown },
    onKey: (key: CheckedKey) => void shown.push({ key, verdict: key.check.verdict }),
  };
}
