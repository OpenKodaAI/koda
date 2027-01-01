import { KodaError } from '../../kernel';
import { migratedTestDb } from '../../db/testing';
import { appendFile } from 'node:fs/promises';
import { describe, it, expect } from 'vitest';
import { transfers, url, push, transfer } from './transfer-fixture';

import { setup } from './testing';

const network = transfers((format) => setup(format, migratedTestDb()));

describe.each(['sha1', 'sha256'] as const)('%s agent authority', (format) => {
  it('L20 AC 8, 23: a repeated push URL cannot dispatch twice under one approval', async () => {
    const { client, cwd, signal, config, inspect, state, operations } = await network(format);
    await appendFile(config, ('pushurl = ' + url + '\n').repeat(2));
    const trustedHash = (await inspect()).gitConfigHash;
    await expect(client.endpoint!({ cwd, signal, transfer, trustedHash })).rejects.toMatchObject({
      code: 'git.credential_host_mismatch',
    });
    expect(state.authorized).toBe(0);
    expect(operations).toHaveLength(0);
  });
  it('L08 AC 42, L20 AC 8: recheck the actual push endpoint without repeating a push or an LFS upload', async () => {
    const { client, cwd, signal, config, commit, run, operations, inspect } = await network(format);
    await commit('.gitattributes', '*.dat filter=lfs\n');
    const pushUrl = 'https://forge.invalid:8443/org/push.git';
    await appendFile(config, 'pushurl = ' + pushUrl + '\n');
    const trustedHash = (await inspect()).gitConfigHash;
    const target = await client.endpoint!({ cwd, signal, transfer, trustedHash });
    expect(target).toMatchObject({ host: 'forge.invalid', port: 8443 });
    expect(JSON.stringify(target)).not.toContain('/org/');
    const agent = { runId: 'run_one', stepId: 'stp_one', execute: false, check() {}, target };
    await run(['ls-remote', '--refs', '--end-of-options', 'origin', 'refs/heads/main'], {
      transfer,
      agent,
      trustedHash,
    });
    expect(operations).toHaveLength(1);
    expect(operations[0]?.[1].slice(-5)).toEqual([
      'ls-remote',
      '--refs',
      '--end-of-options',
      pushUrl,
      'refs/heads/main',
    ]);
    expect(operations[0]?.[2]).toMatchObject({ runId: 'run_one', stepId: 'stp_one' });
    await expect(
      run(push, {
        transfer,
        trustedHash,
        agent: { ...agent, target: { ...target, digest: '0'.repeat(64) } },
      }),
    ).rejects.toMatchObject({ code: 'code.git_config_changed' });
    expect(operations).toHaveLength(1);
  });
  it('L09 AC 27, L20 AC 45: a revoked connection stops the transfer after authorization', async () => {
    const { client, cwd, signal, run, operations, inspect, state, commit } = await network(format);
    await commit('a.md', 'initial\n');
    const trustedHash = (await inspect()).gitConfigHash;
    const target = await client.endpoint!({ cwd, signal, transfer, trustedHash });
    let checks = 0;
    const agent = {
      runId: 'run_one',
      stepId: 'stp_one',
      execute: false,
      target,
      check() {
        checks++;
        if (state.authorized) throw new KodaError('guardrail.denied');
      },
    };
    await expect(run(push, { agent, transfer, trustedHash })).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    expect(checks).toBeGreaterThan(1);
    expect(state).toMatchObject({ authorized: 1, disposed: 1 });
    expect(operations).toHaveLength(0);
  });
});
