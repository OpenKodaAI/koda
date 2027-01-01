import { it, expect } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { activity } from './activity';

it('L16 AC 13: calls record pending and outcome without arguments, retain 500 per account and page ties', async () => {
  const t = migratedTestDb();
  try {
    const accountId = t.ids.next('acc');
    t.db.write(({ conn }) =>
      conn
        .prepare(
          "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) VALUES (?,'github','1','n','h','cli',0)",
        )
        .run(accountId),
    );
    const history = activity(t);
    const input = {
      accountId,
      integrationId: 'github',
      tool: 'pulls.get',
      args: { secret: 'fixture-only' },
    };
    const list = () => history.list(input);
    await history.withActivity(input, async () => expect(list().items[0]?.result).toBe('pending'));
    expect(list().items[0]?.result).toBe('success');
    const result = { isError: true, content: 'fixture-only' };
    expect(
      await history.withActivity(
        input,
        async () => result,
        (reply) => !reply.isError,
      ),
    ).toBe(result);
    expect(list().items[0]?.result).toBe('failure');
    await expect(
      history.withActivity(input, async () => Promise.reject('fixture-only')),
    ).rejects.toBe('fixture-only');
    expect(list().items[0]?.result).toBe('failure');
    expect(
      JSON.stringify(t.db.conn.prepare('SELECT * FROM integration_activity').all()),
    ).not.toContain('fixture-only');
    t.db.write((tx) => {
      for (let i = 0; i < 505; i++) history.system(tx, input, 'connected', 'success');
    });
    expect(t.db.conn.prepare('SELECT count(*) FROM integration_activity').pluck().get()).toBe(500);
    const first = list();
    expect(first.items).toHaveLength(5);
    const second = history.list({ ...input, cursor: first.nextCursor ?? '', limit: 50 });
    expect(new Set([...first.items, ...second.items].map((x) => x.id)).size).toBe(55);
    t.clock.advance(91 * 86400000);
    history.prune();
    expect(list().items).toHaveLength(0);
  } finally {
    t.close();
  }
});
it('L16 AC 13: native forge actions keep their specific keys while arbitrary tool names remain generic', async () => {
  const t = migratedTestDb();
  try {
    const accountId = t.ids.next('acc');
    const id = 'gitlab';
    t.db.write(({ conn }) =>
      conn
        .prepare(
          "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) VALUES (?,?, '1','n','h','cli',0)",
        )
        .run(accountId, id),
    );
    const history = activity(t);
    for (const [tool, key] of Object.entries({
      create_merge_request: 'pr_opened',
      push_branch: 'pushed',
      review_merge_request: 'review_submitted',
      rerun_pipeline: 'job_rerun',
      get_diff: 'tool_call',
    })) {
      const input = { accountId, integrationId: id, tool };
      await history.withActivity(input, async () => true);
      expect(history.list(input).items[0]?.action.key).toBe('integration.activity.' + key);
    }
  } finally {
    t.close();
  }
});
