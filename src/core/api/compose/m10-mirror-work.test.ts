import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';

/** Work that no person starts, on a host with a Core (L06 §5.3 rule 9, L18 §5.8). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('work on a host with a Core', () => {
  it('L18 §5.8, R5106: a request from outside runs there, and the next one goes on in its thread', async () => {
    const h = await pair({});
    const { agents, automations } = h.t.client;
    const id = h.agentId as `agt_${string}`;
    const { rev } = await agents.get({ id });
    await agents.update({ id, rev, patch: { permissions: { audience: 'anyone' } } });
    const { value } = await automations.create({
      name: 'Desk',
      agentId: id,
      prompt: 'Answer it',
      trigger: { kind: 'webhook', payloadIsRequest: true, overlap: 'queue' },
      destination: { kind: 'none', label: '' },
      hostId: h.p.id as `hst_${string}`,
    });
    await h.load([said('The first answer'), said('The second answer')]);
    const last = h.t.db.prepare('select status, error from automation_runs order by rowid desc');
    for (const _ of [1, 2]) {
      await automations.test({ id: value.id });
      await h.until(() => last.get()).toMatchObject({ status: 'success', error: null });
    }
    const runs = 'select status, instruction_source as source from runs order by rowid';
    const outside = { status: 'completed', source: 'external' };
    expect(h.host.prepare(runs).all()).toEqual([outside, outside]);
    const threads = h.t.db.prepare(
      'select conversation_id as id from runs group by conversation_id',
    );
    const [thread, ...more] = threads.all() as { id: string }[];
    expect(more).toEqual([]);
    expect((await h.said(thread?.id ?? '')).map(({ text }) => text)).toEqual(
      expect.arrayContaining(['The first answer', 'The second answer']),
    );
  });
});
