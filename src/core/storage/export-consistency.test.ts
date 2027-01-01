import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, migratedTestDb, type MigratedTestDb } from '../db/testing';
import { inspectArchive } from './archive-inspect';
import { createWholeFile } from './whole-file';
import { runExport } from './export';
import { storageLayout } from './layout';
import { createKnownSchemas } from './schema-hash';

/** Review M1 #18: an archive's manifest describes the bytes the archive holds. */

let t: MigratedTestDb;
beforeEach(() => (t = migratedTestDb()));
afterEach(() => t.close());

/** Exports with the files of the agents, and runs `meanwhile` when they are listed and not yet read. */
async function exported(files: Record<string, string>, meanwhile: (agents: string) => void) {
  const layout = storageLayout(t.dir);
  mkdirSync(layout.tmp, { recursive: true });
  const ws = join(t.dir, 'ws');
  const agents = join(ws, 'agents');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(agents, name)), { recursive: true });
    writeFileSync(join(agents, name), text);
  }
  const schemas = createKnownSchemas(MIGRATIONS, t.clock);
  const dest = join(t.dir, '..', `export-${t.ids.ulid()}.zip`);
  let last: unknown;
  await runExport(
    {
      wholeFile: createWholeFile(t.db, undefined),
      clock: t.clock,
      ids: t.ids,
      layout,
      appVersion: '1.0.0',
      schemaHead: () => schemas.current(),
      extraExcludedTables: () => [],
      workspaceFolder: () => Promise.resolve(ws),
      blobs: { verify: () => Promise.resolve('ok') },
    },
    { dest, includeWorkspaceFiles: true },
    {
      setProgress(progress) {
        last = progress;
        if (progress.phase === 'writing') meanwhile(agents);
      },
    },
  );
  const inspected = await inspectArchive({
    zipPath: dest,
    dir: join(layout.tmp, 'inspect'),
    freeBytes: undefined,
    schemas,
  });
  const paths = inspected.manifest.entries.map(({ path }) => path);
  return { paths: paths.filter((path) => path.startsWith('workspace/')), last };
}

describe('export consistency (L02 §5.10)', () => {
  it('L02 AC 13: a workspace file that changes while the export runs still yields an importable archive', async () => {
    const { paths } = await exported({ 'scout/AGENT.md': '# before' }, (agents) =>
      writeFileSync(join(agents, 'scout/AGENT.md'), '# after, and longer'),
    );
    expect(paths).toEqual(['workspace/agents/scout/AGENT.md']);
  });

  it('L02 §5.10: a workspace file that is deleted while the export runs does not end it', async () => {
    const files = { 'scout/AGENT.md': '# Scout', 'scout/build.tmp': 'soon gone' };
    const { paths, last } = await exported(files, (agents) =>
      rmSync(join(agents, 'scout/build.tmp')),
    );
    expect(paths).toEqual(['workspace/agents/scout/AGENT.md']);
    expect(last).toMatchObject({ phase: 'writing' });
  });

  it('L02 §5.10: a workspace file that cannot be read is left out, and the end says so', async () => {
    const files = { 'scout/AGENT.md': '# Scout', 'scout/odd': 'x', 'scout/tail.md': 'last' };
    const { paths, last } = await exported(files, (agents) => {
      // Reading a folder as a file fails for every user of every system.
      rmSync(join(agents, 'scout/odd'));
      mkdirSync(join(agents, 'scout/odd'));
    });
    expect(paths).toEqual(['workspace/agents/scout/AGENT.md', 'workspace/agents/scout/tail.md']);
    expect(last).toEqual({ done: 1, total: 4, phase: 'left_out' });
  });
});
