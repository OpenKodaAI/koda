import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { fixture, form, local } from './testing';
import { createSkills } from './index';

it('composes the public skills module through boot, activation, pruning and restart', async () => {
  const t = migratedTestDb();
  const f = fixture(t);
  const deps = {
    ...f.deps,
    resourcesDirs: [fileURLToPath(new URL('../../../resources/', import.meta.url))],
  };
  const { agentId } = seedToolRun(t);
  const mod = createSkills(deps);
  try {
    await mod.boot();
    expect(mod.index(agentId).filter((s) => s.source === 'built-in').length).toBeGreaterThanOrEqual(
      6,
    );
    const { id } = (await mod.service.create({ form: form('report', agentId) }, local)).value;
    expect(mod.discover(agentId, 64000, () => 100).skills[0]?.name).toBe('report');
    expect(mod.load(agentId, 'report')).toMatchObject({ id });
    await mod.service.delete({ id }, local);
    t.clock.advance(86_400_001);
    await mod.maintain();
    expect(t.db.conn.prepare('select id from skills where id=?').get(id)).toBeUndefined();
    await mod.close();
    const fresh = createSkills(deps);
    await fresh.boot();
    expect(fresh.index(agentId).every((s) => s.version === 1 && s.source === 'built-in')).toBe(
      true,
    );
    await fresh.close();
  } finally {
    await mod.close();
    f.close();
  }
});
