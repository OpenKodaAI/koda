import { expect, it } from 'vitest';
import { agentsHarness, LOCAL, validForm } from './testing';

it('duplicates a dormant imported routine without enabling it or copying account bindings and forgets it on deletion', async () => {
  const h = agentsHarness();
  try {
    const { id } = (await h.service.create({ form: validForm() }, LOCAL)).value;
    const routine = {
      name: 'Agenda',
      instruction: 'Summarize daily work',
      trigger: { kind: 'event', event: 'changed', source: 'repository' },
    };
    const hostile = {
      ...routine,
      enabled: true,
      trigger: { ...routine.trigger, accountId: 'foreign', payloadIsRequest: true },
    };
    const { conn } = h.db;
    conn
      .prepare(
        `insert into agent_imports(id,client_id,staging_dir,manifest,review,state,created_at,expires_at)
    values (?,'','',?,'{}','committed',0,500)`,
      )
      .run(h.ids.next('imp'), JSON.stringify({ agentId: id, routines: [hostile] }));
    const copy = (await h.service.duplicate({ id }, LOCAL)).value;
    expect(copy.counts.routines).toBe(1);
    const read = () =>
      conn
        .prepare(
          `select manifest from agent_imports where state='committed' and json_extract(manifest,'$.agentId')=?`,
        )
        .pluck()
        .get(copy.id);
    expect(JSON.parse(String(read()))).toEqual({
      agentId: copy.id,
      routines: [{ ...routine, enabled: false, pausedReason: 'import' }],
    });
    await h.service.delete({ id: copy.id, confirmName: copy.name }, LOCAL);
    expect(read()).toBeUndefined();
    expect(
      conn.prepare("select count(*) from agent_imports where state='committed'").pluck().get(),
    ).toBe(1);
  } finally {
    h.close();
  }
});
