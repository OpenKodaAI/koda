import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What keeps the app open without a window (L01 §5.5, §5.6). */

const TIME = { timeout: 60_000 };
const HOUR = 3_600_000;
const start = () => startFakeProviderServer([...defaultRoutes]);
const pair = mirrorPair(start);
const desktop = desktopFixture(start);

describe('the activity that main reads', TIME, () => {
  it('L01 §5.6: keeps the computer awake while Koda is open, until the person turns that off', async () => {
    const t = await desktop();
    const told = () =>
      t.hostBridge.calls.filter(({ method }) => method === 'tray.setState').at(-1)?.params;
    const activity = () => t.client.system.activity({});
    expect(await activity()).toMatchObject({ runningRuns: 0, keepAwake: true });
    await t.client.settings.set({ key: 'keepAwake', value: false });
    expect(await activity()).toMatchObject({ keepAwake: false });
    // Main hears it without asking.
    t.clock.advance(1_000);
    expect(told()).toMatchObject({ activity: { keepAwake: false } });
    await t.client.settings.reset({ keys: ['keepAwake'] });
    expect(await activity()).toMatchObject({ keepAwake: true });
  });

  it('L01 §5.5: says that an automation is on, and that the last one is off', async () => {
    const t = await desktop();
    const { agent } = await t.chat('Ada');
    const told = () =>
      t.hostBridge.calls.filter(({ method }) => method === 'tray.setState').at(-1)?.params;
    const activity = () => t.client.system.activity({});
    expect(await activity()).not.toHaveProperty('automationsEnabled');
    const { value } = await t.client.automations.create({
      ...{ name: 'Every hour', agentId: agent.id, prompt: 'Look.', hostId: null },
      trigger: { kind: 'schedule', cron: '0 * * * *', tz: 'UTC' },
      destination: { kind: 'none', label: '' },
    });
    expect(await activity()).toMatchObject({ automationsEnabled: true });
    // Main hears it without asking.
    t.clock.advance(1_000);
    expect(told()).toMatchObject({ activity: { automationsEnabled: true } });
    await t.client.automations.setEnabled({ id: value.id, enabled: false });
    expect(await activity()).not.toHaveProperty('automationsEnabled');
    t.clock.advance(1_000);
    expect(told()).not.toHaveProperty('activity.automationsEnabled');
  });

  it('L09 §5.16: shows a kill switch that was on before this start', async () => {
    const t = await desktop();
    await t.client.guardrails.engageKillSwitch({});
    await t.restart();
    const from = t.hostBridge.calls.length;
    t.clock.advance(1_000);
    expect(
      t.hostBridge.calls.slice(from).filter(({ method }) => method === 'tray.setState'),
    ).toMatchObject([{ params: { killSwitchEngaged: true } }]);
  });

  it.skipIf(process.platform === 'win32')(
    'L01 §5.5: counts a run on a host apart, only while there is a link to it',
    async () => {
      const h = await pair();
      const activity = () => h.t.client.system.activity({});
      await h.t.client.settings.set({ key: 'keepAwake', value: false });
      await h.load([said('Slowly.', { delayMs: HOUR })]);
      const { runId } = await h.send(await h.talk(), 'Go');
      await h.until(() => h.run(runId)).toMatchObject({ status: 'running' });
      expect(await activity()).toMatchObject({ runningRuns: 0, hostRuns: 1, keepAwake: true });
      await h.away();
      expect(await activity()).not.toHaveProperty('hostRuns');
      expect(await activity()).toMatchObject({ runningRuns: 0, keepAwake: false });
      await h.back();
      expect(await activity()).toMatchObject({ hostRuns: 1 });
      await h.t.client.runs.stop({ runId });
      await h.until(() => h.run(runId)).toMatchObject({ status: 'cancelled' });
      expect(await activity()).not.toHaveProperty('hostRuns');
    },
  );
});
