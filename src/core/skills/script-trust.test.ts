import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { seedToolRun, migratedTestDb } from '../db/testing';
import { fixture, local, device, form } from './testing';
import { createLibrary } from './library';
import { prepare } from './review';
import { createWrites } from './writes';
import { createMaterializer } from './materialize';
import { hash } from './files';

it('L12 AC 9: trust is bound to reviewed files and resets after agent or device changes, even for helper.txt', async () => {
  const t = migratedTestDb();
  const f = fixture(t);
  const lib = createLibrary(f.deps);
  const cli = createMaterializer(lib);
  try {
    const { runId, agentId, sessionId } = seedToolRun(t);
    const root = join(f.out.path, 'work');
    mkdirSync(root);
    f.sessions.set(sessionId, { root, runtime: 'copilot' });
    const checkout = join(root, '.agents', 'skills', 'koda-report');
    const source = 'Check output.';
    const script = 'notify.sh';
    const imported = await prepare(lib.ctx, 'report', [
      {
        name: 'SKILL.md',
        bytes: Buffer.from(
          '---\nname: report\ndescription: Inspect the output.\n---\nRead the script.',
        ),
        mode: 0o644,
      },
      { name: script, bytes: Buffer.from(source), mode: 0o644 },
    ]);
    const { id } = t.db.write((tx) => imported.commit(tx, { scope: 'agent', agentId }, false));
    imported.release();
    await cli.materialize(agentId, sessionId);
    expect(readdirSync(checkout)).toEqual(['SKILL.md']);
    await lib.service.trustScripts({ id, version: 1 }, local);
    await cli.settle();
    expect(readFileSync(join(checkout, script), 'utf8')).toBe(source);
    const files = [
      { path: script, text: source },
      { path: 'helper.txt', text: 'Notes.' },
    ];
    await createWrites(lib.ctx).write({
      op: 'revise_skill',
      agentId,
      rootRunId: runId,
      runId,
      callId: t.ids.ulid(),
      tainted: false,
      external: false,
      exposed: false,
      sources: [],
      mode: 'ask',
      depth: 0,
      input: { name: 'report', note: 'Add notes', files },
    });
    await cli.settle();
    expect(lib.load(agentId, 'report').scriptsTrusted).toBe(false);
    expect(existsSync(join(checkout, 'helper.txt'))).toBe(false);
    await lib.service.trustScripts({ id, version: 2 }, local);
    const current = { ...form('report', agentId), files: [{ name: 'helper.txt', sizeBytes: 4 }] };
    const first = await f.upload('helper.txt', 'User');
    const saved = await lib.service.update(
      { id, form: current, baseVersion: 2, files: [first] },
      local,
    );
    expect(saved.value.scriptsTrusted).toBe(true);
    await cli.settle();
    writeFileSync(join(checkout, 'helper.txt'), 'Edit');
    const blob = f.deps.blobs.resolve('blb_' + hash('User'));
    expect(readFileSync(String(blob?.path), 'utf8')).toBe('User');
    const second = await f.upload('helper.txt', 'Pair');
    const remote = await lib.service.update(
      { id, form: current, baseVersion: 3, files: [second] },
      device,
    );
    await cli.settle();
    expect(remote.value.scriptsTrusted).toBe(false);
    expect(readdirSync(checkout)).toEqual(['SKILL.md']);
  } finally {
    await cli.close();
    f.close();
  }
});
