import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, turn } from './m4-fixture';
import { call, done, withHostAgent } from './m10-host-agent-fixture';

/** Work that nobody types, on an SSH host in the composed Core (L24b §5.5, L18 §5.9). */

const agentWithHost = withHostAgent(() => startFakeProviderServer([...defaultRoutes]));

async function open() {
  const rig = await agentWithHost();
  const { t, id, agent, hosts } = rig;
  const { value } = await t.client.automations.create({
    name: 'Digest',
    agentId: agent.id,
    prompt: 'Write the digest of today. {{precheck}}',
    trigger: { kind: 'schedule', cron: '0 * * * *', tz: 'UTC' },
    hostId: id as `hst_${string}`,
  });
  const runs = () =>
    t.db
      .prepare('select status, skip_reason, error, run_id from automation_runs order by rowid')
      .all() as { status: string; skip_reason: string | null; run_id: string | null }[];
  return {
    ...rig,
    automation: value.id,
    /** Its next run ends like this. */
    async ends(index: number, wanted: object) {
      await expect
        .poll(async () => {
          t.clock.advance((await hosts.state(id)) === 'backoff' ? 5_000 : 0);
          return runs()[index];
        }, POLL)
        .toMatchObject(wanted);
      return runs()[index];
    },
    check: (...argv: string[]) => t.client.automations.setPrecheck({ id: value.id, argv }),
    runNow: () => t.client.automations.runNow({ id: value.id }),
  };
}

describe.skipIf(process.platform === 'win32')('work without a person on an SSH host', () => {
  it('L24b §5.5, L18 AC 16: an automation checks and works in the folder of its agent there', async () => {
    const { t, id, folder, ends, check, runNow, audit, results } = await open();
    await check('/bin/sh', '-c', 'pwd > where; [ -f ready ] && echo "found $(cat ready)"');
    await runNow();
    await ends(0, { status: 'skipped', skip_reason: 'precheck' });
    expect(readFileSync(join(folder, 'where'), 'utf8')).toBe(`${folder}\n`);
    expect(await t.calls()).toHaveLength(0);

    writeFileSync(join(folder, 'ready'), 'three letters');
    await t.load([turn([call('write_file', { path: 'digest', content: 'Three letters.' })]), done]);
    await runNow();
    const { run_id: runId } = (await ends(1, { status: 'success' })) ?? {};
    expect(t.db.prepare('select host_id from runs where id = ?').pluck().get(runId)).toBe(id);
    expect((await results()).includes('found three letters')).toBe(true);
    expect(readFileSync(join(folder, 'digest'), 'utf8')).toBe('Three letters.');
    expect(audit()).toEqual([
      expect.objectContaining({ principal: 'system', hostId: id, cwd: folder, exitCode: 1 }),
      expect.objectContaining({ principal: 'system', hostId: id, cwd: folder, exitCode: 0 }),
    ]);
  });

  it('L18 §5.9: a check waits for its host, and one outside of the folder of the agent fails', async () => {
    const { t, fake, folder, home, hosts, id, automation, ends, check, runNow } = await open();
    await check('/bin/sh', '-c', 'touch checked; exit 1');
    await t.client.hosts.disconnect({ id });
    fake.link.cut({ refuse: true });
    await runNow();
    await expect.poll(() => hosts.state(id), POLL).toBe('backoff');
    expect(existsSync(join(folder, 'checked'))).toBe(false);
    fake.link.restore();
    await ends(0, { status: 'skipped', skip_reason: 'precheck' });
    expect(existsSync(join(folder, 'checked'))).toBe(true);

    await t.client.automations.setPrecheck({ id: automation, argv: ['true'], cwd: home });
    await runNow();
    await ends(1, { status: 'failed' });
  });
});
