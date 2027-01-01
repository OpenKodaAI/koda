import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { ToolPermissionRow } from '../ports';
import { discoveryFixture } from '../testing/dynamic';
import { toolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';

it('L15 §8 and L03 §5.14 scope one permission batch to matched tools, then recheck the next read and call', ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const discovery = discoveryFixture(t);
  discovery.add('a_remote', { declared: ['send'], defaults: ['network'] });
  discovery.add('b_foreign');
  discovery.add('z_local', { origin: 'integration', originRef: 'local' });
  t.db.conn.exec(`update tool_definitions set classes='["read"]';
    update tool_definitions set origin_ref='another_server' where name='b_foreign'`);
  const h = toolHarness(t, { dynamic: discovery.source });
  const native = vi.fn(() => true);
  h.registry.register({ ...testSpecs().echo, available: native });
  h.registry.sync();
  const ctx = { sessionId: h.sessionId, agentId: h.agentId, tainted: false };
  const c = h.covered.covered;
  const checked = vi.fn(() => ({ enabled: 1, classesOverride: null }));
  c.effective = checked;
  c.checkMissing = vi.fn();
  let revoked = false;
  const query = vi.fn((rows: readonly ToolPermissionRow[]) => {
    expect(native).toHaveBeenCalled();
    return rows.map((row) =>
      revoked || row.name === 'z_local' ? null : { enabled: 1, classesOverride: '["read"]' },
    );
  });
  c.effectiveMany = query;
  const views = h.registry.discover(ctx);
  expect(query).toHaveBeenCalledOnce();
  expect(query.mock.calls[0]?.[0]).toEqual([
    expect.objectContaining({
      name: 'a_remote',
      origin: 'mcp',
      classes: expect.stringContaining('"send"'),
    }),
    expect.objectContaining({ name: 'z_local', origin: 'integration' }),
  ]);
  expect(views.map((v) => v.name)).toEqual(['a_remote', 'echo']);
  expect(views[0]?.effectiveClasses).toEqual(expect.arrayContaining(['read', 'send']));
  expect(checked).toHaveBeenCalledTimes(1);
  expect(h.registry.dynamic('a_remote', ctx)?.effectiveClasses).toEqual(
    expect.arrayContaining(['send', 'network']),
  );
  expect(checked).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenCalledOnce();
  revoked = true;
  expect(h.registry.discover(ctx).map((v) => v.name)).toEqual(['echo']);
  expect(query).toHaveBeenCalledTimes(2);
  expect(c.checkMissing).toHaveBeenCalledTimes(2);
  c.effectiveMany = () => [{ enabled: 1, classesOverride: null }];
  expect(h.registry.discover(ctx).map((v) => v.name)).toEqual(['echo']);
  c.effectiveMany = () => [];
  expect(h.registry.discover(ctx).map((v) => v.name)).toEqual(['echo']);
});
