import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { writeExactDiff } from '../../../../test/fixtures/git';
import { summary } from '../../../../test/fixtures/m5-workload';
import { desktopFixture } from './m4-fixture';
import { localCheckout } from './m6-checkout-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

describe.each(['sha1', 'sha256'] as const)('L20 AC 1 / §5.5: composed %s code.diff', (format) => {
  it('returns the complete exact MiB and truncates a subsequent line at the same boundary', async () => {
    const app = await desktop();
    const project = await localCheckout(app, format);
    const { root, worktreeId } = project;
    await writeExactDiff(project);
    const path = 'a.md';
    const diff = () => app.client.code.diff({ worktreeId, path, staged: false });
    const exact = await diff();
    expect(exact.added).toBe(1022);
    expect(exact.removed).toBe(1);
    expect(exact.truncated).toBe(false);
    await appendFile(join(root, path), 'extra\n');
    const over = await diff();
    expect(over.truncated).toBe(true);
    expect(over.added).toBe(1022);
    expect(over.hunks[0]?.lines.at(-1)).toEqual(exact.hunks[0]?.lines.at(-1));
  });

  it('keeps a staged rename separate from its working edit and from untracked files', async () => {
    const app = await desktop();
    const { root, worktreeId, git } = await localCheckout(app, format);
    const diff = (path: string, staged = false) =>
      app.client.code.diff({ worktreeId, path, staged });
    const path = 'renamed file.md';
    await git('mv', '--', 'a.md', path);
    await writeFile(join(root, path), 'new working line\n');
    expect(await diff(path, true)).toMatchObject({
      status: 'renamed',
      path,
      previousPath: 'a.md',
      added: 0,
      removed: 0,
      hunks: [],
    });
    expect(await diff(path)).toMatchObject({ status: 'modified', path, added: 1, removed: 1 });
    await writeFile(join(root, 'fresh.ts'), 'first\nsecond\n');
    expect(await diff('fresh.ts')).toMatchObject({
      status: 'added',
      language: 'typescript',
      added: 2,
      removed: 0,
      binary: false,
    });
    await writeFile(join(root, 'opaque'), Buffer.from([1, 0, 2]));
    expect(await diff('opaque')).toMatchObject({ status: 'added', binary: true, hunks: [] });
  });

  it('preserves the staged patch, masks multiline patterns and never returns malformed working bytes', async () => {
    const app = await desktop();
    const { code } = app.client;
    const { root, worktreeId, git } = await localCheckout(app, format);
    const path = 'a.md';
    const file = join(root, path);
    const diff = (staged: boolean) => code.diff({ worktreeId, path, staged });
    await writeFile(file, 'staged\n');
    await git('add', '--', path);
    const block = ['-----BEGIN PRIVATE KEY-----', 'x'.repeat(130000), '-----END PRIVATE KEY-----'];
    await writeFile(file, ['working', ...block, 'tail', ''].join('\n'));
    const working = await diff(false);
    const added = working.hunks[0]?.lines.filter((line) => line.kind === 'add');
    expect(added?.length).toBe(3);
    expect(added?.[0]?.content === 'working').toBe(true);
    expect(added?.[1]?.content === '[redacted:pem]').toBe(true);
    expect(added?.[2]?.content === 'tail').toBe(true);
    await writeFile(file, Buffer.concat([Buffer.from('valid\n'), Buffer.from([0xc3])]));
    await expect(diff(false)).rejects.toMatchObject({ code: 'core.internal' });
    expect((await diff(true)).hunks[0]?.lines).toContainEqual({
      kind: 'add',
      newNumber: 1,
      content: 'staged',
    });
    await writeFile(file, Buffer.from([0, 0xff]));
    expect(await diff(false)).toMatchObject({ binary: true, hunks: [], added: 0, removed: 0 });
  });

  it.runIf(process.env['KODA_PROJECT_BENCH'] === 'local')(
    'L20 §8: complete in-process reply for a 1 MiB Git patch before client transport',
    async ({ annotate }) => {
      const app = await desktop();
      const project = await localCheckout(app, format);
      await writeExactDiff(project);
      const { worktreeId } = project;
      const path = 'a.md';
      const elapsed: number[] = [];
      for (let i = 0; i <= 20; i++) {
        const start = performance.now();
        const reply = await app.client.code.diff({ worktreeId, path, staged: false });
        elapsed.push(performance.now() - start);
        expect(reply.truncated).toBe(false);
        expect(reply.added).toBe(1022);
        expect(reply.removed).toBe(1);
        expect(reply.hunks[0]?.lines.at(-1)).toEqual({
          kind: 'add',
          newNumber: 1022,
          content: 'a'.repeat(1023),
        });
      }
      const result = summary(elapsed);
      await annotate(JSON.stringify({ format, result, elapsed }));
      expect(result.p95).toBeLessThanOrEqual(100);
    },
  );
});
