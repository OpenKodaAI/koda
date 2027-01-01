import { sample } from '../../../test/fixtures/timing';
import { cpus, platform, arch, totalmem } from 'node:os';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { fixture, form, local } from './testing';
import { createSkills } from './index';
import { hash, MB } from './files';

async function library() {
  const t = migratedTestDb();
  const f = fixture(t);
  const mod = createSkills(f.deps);
  try {
    const { agentId } = seedToolRun(t);
    for (let i = 0; i < 600; i++)
      await mod.service.create({ form: form('sample-' + i, i < 100 ? agentId : undefined) }, local);
    const index = await sample(100, async () => {
      expect(mod.index(agentId)).toHaveLength(600);
    });
    const list = await sample(100, async () => {
      const page = await mod.service.list({ limit: 500 }, local);
      const cursor = page.nextCursor;
      if (!cursor) throw new Error('Missing page');
      const rest = await mod.service.list({ cursor, limit: 500 }, local);
      expect(page.items.length + rest.items.length).toBe(600);
    });
    return { index, list };
  } finally {
    await mod.close();
    f.close();
  }
}

async function materialize() {
  const t = migratedTestDb();
  const f = fixture(t);
  const mod = createSkills(f.deps);
  try {
    const { agentId, sessionId } = seedToolRun(t);
    const root = join(f.out.path, 'work');
    mkdirSync(root);
    f.sessions.set(sessionId, { root, runtime: 'claude-cli' });
    for (let i = 0; i < 50; i++)
      await mod.service.create({ form: form('sample-' + i, agentId) }, local);
    let close = async () => {};
    return await sample(
      20,
      async () => {
        const lease = await mod.materialize(agentId, sessionId);
        close = lease.release;
        expect(t.db.conn.prepare('select count(*) from skill_materializations').pluck().get()).toBe(
          50,
        );
      },
      () => close(),
    );
  } finally {
    await mod.close();
    f.close();
  }
}

async function stage() {
  const t = migratedTestDb();
  const f = fixture(t);
  const mod = createSkills(f.deps);
  try {
    const doc = Buffer.from(
      '---\nname: report\ndescription: Verify a fixed fixture.\n---\nReport.',
    );
    const files = [{ name: 'report/SKILL.md', bytes: doc }];
    for (let i = 0; i < 4; i++)
      files.push({
        name: 'report/image-' + i,
        bytes: Buffer.alloc(5 * MB - (i ? 0 : doc.length), 240 + i),
      });
    await f.deps.archives.writeZip(f.target, files);
    const sha256 = hash(readFileSync(f.target));
    const timings = await sample(
      20,
      async () => {
        const grant = t.ids.ulid().slice(0, 22);
        f.grants.set(grant, { path: f.target, kind: 'file' });
        const result = await mod.service.importStage({ grant }, local);
        expect(result.value.skills[0]?.files).toHaveLength(4);
      },
      async () => {
        t.clock.advance(3600001);
        await mod.maintain();
      },
    );
    return { sha256, ...timings };
  } finally {
    await mod.close();
    f.close();
  }
}

it.runIf(process.env['KODA_SKILLS_PERF'] === '1')(
  'measures L12 §8 on the local host in milliseconds',
  { timeout: 120_000 },
  async () => {
    const host = { os: platform(), arch: arch(), cpu: cpus()[0]?.model, ram: totalmem() };
    const measurements = {
      host,
      ...(await library()),
      materialize: await materialize(),
      stage: await stage(),
    };
    const output = process.env['KODA_SKILLS_REPORT'];
    if (output) writeFileSync(output, JSON.stringify(measurements), { flag: 'wx', mode: 0o600 });
    else console.warn('skills-p95 ' + JSON.stringify(measurements));
  },
);
