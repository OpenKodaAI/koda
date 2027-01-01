import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { openSync, closeSync, ftruncateSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { MAX_WHOLE_READ_BYTES, purgeTrash } from '../../workspace';
import { toolHarness, type ToolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';
import { createReadLedger, fileTools } from './catalogue';
import { LEDGER_FILES_PER_SESSION, LEDGER_SESSIONS } from './common';

let t: MigratedTestDb;
let h: ToolHarness;
let root: string;
beforeEach(() => {
  t = migratedTestDb();
  h = toolHarness(t, { specs: [testSpecs().fetchLike] });
  for (const spec of fileTools({
    ledger: createReadLedger(),
    results: h.results,
    taint: h.taint.taint,
  }))
    h.registry.register(spec);
  h.registry.sync();
  root = h.scopes.root;
});
afterEach(() => t.close());

const run = (tool: string, args: unknown) =>
  h.pipeline.run(h.call(tool, args), new AbortController().signal);
const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

describe('file tools (L08 §5.10)', () => {
  it('L08 AC 7: write_file over a file not read since its last mtime fails tool.stale_file', async () => {
    writeFileSync(join(root, 'a.txt'), 'one\n');
    expect(await run('write_file', { path: 'a.txt', content: 'two' })).toMatchObject({
      status: 'failed',
      errorCode: 'tool.stale_file',
    });
    await run('read_file', { path: 'a.txt' });
    expect(await run('write_file', { path: 'a.txt', content: 'two' })).toMatchObject({
      status: 'done',
    });
    // Changed behind the agent's back: stale again.
    writeFileSync(join(root, 'a.txt'), 'three');
    utimesSync(join(root, 'a.txt'), new Date(Date.UTC(2030, 0, 1)), new Date(Date.UTC(2030, 0, 1)));
    expect(await run('write_file', { path: 'a.txt', content: 'four' })).toMatchObject({
      errorCode: 'tool.stale_file',
    });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('three');
  });

  it('write_file creates new files (create_dirs) and reports the create view', async () => {
    const call = h.call('write_file', {
      path: 'src/new/x.ts',
      content: 'a\nb\n',
      create_dirs: true,
    });
    expect(await h.pipeline.run(call, new AbortController().signal)).toMatchObject({
      status: 'done',
    });
    expect(readFileSync(join(root, 'src/new/x.ts'), 'utf8')).toBe('a\nb\n');
    expect(h.row(call.stepId)).toMatchObject({ view_kind: 'create', added: 2 });
  });

  it('write_file creates the folders of a Windows host, whatever this computer is', async () => {
    const { scope } = h.scopes;
    const here = (path: string) =>
      join(root, ...path.replace(/^C:/, '').split('\\').filter(Boolean));
    const made: string[] = [];
    const workspace = new Proxy(scope.workspace, {
      get(target, name) {
        const member: unknown = Reflect.get(target, name);
        if (typeof member !== 'function') return member;
        return (path: string, ...rest: unknown[]): unknown => {
          if (name === 'mkdir') made.push(path);
          return Reflect.apply(member, target, [here(path), ...rest]);
        };
      },
    });
    Object.assign(scope, {
      workspace,
      resolvePath: (path: string) => Promise.resolve({ real: path, inRoots: true }),
    });
    const input = { path: 'C:\\a\\b\\c.txt', content: 'x', create_dirs: true };
    expect(await run('write_file', input)).toMatchObject({ status: 'done' });
    expect(made).toEqual(['C:\\a', 'C:\\a\\b']);
    expect(readFileSync(join(root, 'a/b/c.txt'), 'utf8')).toBe('x');
  });

  it('L08 AC 8: edit_file with a non-unique old_string fails and leaves the file byte-identical', async () => {
    const original = 'let a = 1;\nlet a = 1;\n';
    writeFileSync(join(root, 'b.ts'), original);
    const out = await run('edit_file', {
      path: 'b.ts',
      edits: [{ old_string: 'let a = 1;', new_string: 'let b = 2;' }],
    });
    expect(out).toMatchObject({ status: 'failed', errorCode: 'tool.edit_not_unique' });
    expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe(original);
    const partial = await run('edit_file', {
      path: 'b.ts',
      edits: [
        { old_string: 'let a = 1;', new_string: 'x', replace_all: true },
        { old_string: 'missing', new_string: 'y' },
      ],
    });
    expect(partial.errorCode).toBe('tool.edit_no_match');
    expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe(original);
    const ok = await run('edit_file', {
      path: 'b.ts',
      edits: [{ old_string: 'let a = 1;', new_string: 'let b = 2;', replace_all: true }],
    });
    expect(json(ok.modelResult)).toMatchObject({ added: 2, removed: 2 });
    expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe('let b = 2;\nlet b = 2;\n');
  });

  it('L08 AC 20: [edit_file A, read_file A] in one step returns the edited content from the read', async () => {
    writeFileSync(join(root, 'c.txt'), 'old text\n');
    const [edit, read] = await h.pipeline.runStep(
      [
        h.call('edit_file', { path: 'c.txt', edits: [{ old_string: 'old', new_string: 'new' }] }),
        h.call('read_file', { path: 'c.txt' }),
      ],
      new AbortController().signal,
    );
    expect(edit?.status).toBe('done');
    expect(json(read?.modelResult ?? '{}')).toMatchObject({ content: 'new text' });
  });

  it('L08 AC 9: delete_path moves the target to the run trash; it is kept for 7 days', async () => {
    mkdirSync(join(root, 'd'));
    writeFileSync(join(root, 'd', 'f.txt'), 'keep me');
    expect((await run('delete_path', { path: 'd' })).errorCode).toBe('tool.invalid_input');
    const out = await run('delete_path', { path: 'd', recursive: true });
    const trashed = String(json(out.modelResult).trashed);
    expect(existsSync(join(root, 'd'))).toBe(false);
    expect(trashed.startsWith(join(t.dir, 'trash', h.runId))).toBe(true);
    expect(readFileSync(join(trashed, 'f.txt'), 'utf8')).toBe('keep me');
    await purgeTrash(join(t.dir, 'trash'), t.clock.now() + 6 * 86_400_000, 7);
    expect(existsSync(trashed)).toBe(true);
    await purgeTrash(join(t.dir, 'trash'), t.clock.now() + 8 * 86_400_000, 7);
    expect(existsSync(trashed)).toBe(false);
  });

  it('refuses writes inside .git and outside the write scope', async () => {
    mkdirSync(join(root, '.git'));
    expect(await run('write_file', { path: '.git/config', content: 'x' })).toMatchObject({
      errorCode: 'guardrail.denied',
    });
    expect(
      await run('write_file', { path: join(t.dir, 'elsewhere.txt'), content: 'x' }),
    ).toMatchObject({
      errorCode: 'guardrail.outside_scope',
    });
    expect(existsSync(join(t.dir, 'elsewhere.txt'))).toBe(false);
  });

  it('L08 AC 46: read_file of a file outside every root taints the session', async () => {
    writeFileSync(join(root, 'in.txt'), 'inside');
    writeFileSync(join(t.dir, 'out.txt'), 'outside');
    const inside = await run('read_file', { path: 'in.txt' });
    expect(inside.modelResult.startsWith('<untrusted_content')).toBe(false);
    expect(h.taint.untrusted).toEqual([]);
    const outside = await run('read_file', { path: join(t.dir, 'out.txt') });
    expect(outside.modelResult.startsWith('<untrusted_content')).toBe(true);
    expect(h.taint.untrusted).toHaveLength(1);
  });

  it('L03 AC 11: reads of ~/.ssh keys, the data dir and a symlink to ~/.aws/credentials are denied', async () => {
    writeFileSync(join(h.scopes.denied, 'id_ed25519'), 'PRIVATE');
    writeFileSync(join(h.scopes.dataDir, 'koda.db'), 'DB');
    writeFileSync(join(h.scopes.aws, 'credentials'), 'AWS');
    symlinkSync(join(h.scopes.aws, 'credentials'), join(root, 'creds'));
    for (const path of [
      join(h.scopes.denied, 'id_ed25519'),
      join(h.scopes.dataDir, 'koda.db'),
      'creds',
    ]) {
      const out = await run('read_file', { path });
      expect(out.errorCode).toBe('guardrail.denylisted_path');
      expect(out.modelResult).not.toMatch(/PRIVATE|DB|AWS/);
    }
  });

  it('read_file pages by whole lines and refuses binary files', async () => {
    writeFileSync(
      join(root, 'lines.txt'),
      Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join('\n'),
    );
    const page = json(
      (await run('read_file', { path: 'lines.txt', offset_line: 11, limit_lines: 5 })).modelResult,
    );
    expect(page).toMatchObject({
      content: 'l11\nl12\nl13\nl14\nl15',
      total_lines: 30,
      next_offset: 16,
    });
    writeFileSync(join(root, 'bin'), Buffer.from([0, 1, 2, 3]));
    expect((await run('read_file', { path: 'bin' })).errorCode).toBe('tool.binary_file');
  });

  it('read_tool_output keeps the source call untrusted (L08 §5.5)', async () => {
    const big = 'z'.repeat(50_000);
    const src = h.call('fetch_page', { body: big });
    await h.pipeline.run(src, new AbortController().signal);
    const page = await run('read_tool_output', { ref: src.stepId, offset: 0, limit_bytes: 1000 });
    expect(page.modelResult).toMatch(/^<untrusted_content id="[0-9a-f]{16}" source="fetch_page"/);
    expect(page.modelResult).toContain('[next_offset: 1000]');
  });

  it('list_dir and search_files', async () => {
    mkdirSync(join(root, 'pkg'));
    writeFileSync(join(root, 'pkg', 'one.ts'), 'export const needle = 1;\n');
    writeFileSync(join(root, 'pkg', 'two.md'), 'nothing\n');
    const list = json((await run('list_dir', { path: 'pkg', glob: '*.ts' })).modelResult);
    expect(list).toMatchObject({
      entries: [expect.objectContaining({ name: 'one.ts' })],
      truncated: false,
    });
    const found = json((await run('search_files', { pattern: 'needle' })).modelResult);
    expect(found).toMatchObject({
      matches: [expect.objectContaining({ path: 'pkg/one.ts', line: 1 })],
    });
  });

  it('move_path checks both ends against the write scope', async () => {
    writeFileSync(join(root, 'm.txt'), 'x');
    expect((await run('move_path', { from: 'm.txt', to: 'n.txt' })).status).toBe('done');
    expect(existsSync(join(root, 'n.txt'))).toBe(true);
    expect((await run('move_path', { from: 'n.txt', to: join(t.dir, 'n.txt') })).errorCode).toBe(
      'guardrail.outside_scope',
    );
  });

  it.skipIf(process.platform === 'win32')(
    'adv-m3 tools #8: read_file and edit_file refuse a FIFO without blocking',
    async () => {
      const fifo = join(root, 'pipe');
      expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
      expect(await run('read_file', { path: 'pipe' })).toMatchObject({
        status: 'failed',
        errorCode: 'tool.invalid_input',
      });
      const edit = await run('edit_file', {
        path: 'pipe',
        edits: [{ old_string: 'a', new_string: 'b' }],
      });
      expect(edit).toMatchObject({ status: 'failed', errorCode: 'tool.invalid_input' });
      // The workspace refuses it at the handle too (a race between lstat and open).
      await expect(h.scopes.scope.workspace.readFile(fifo)).rejects.toMatchObject({
        code: 'tool.invalid_input',
      });
    },
  );

  it('adv-m3 tools #8: whole-file reads are capped; read_file pages a large file by range', async () => {
    const big = join(root, 'big.log');
    writeFileSync(big, 'first line\nsecond line\n');
    const fd = openSync(big, 'r+');
    ftruncateSync(fd, MAX_WHOLE_READ_BYTES + 1); // sparse: no disk or memory used
    closeSync(fd);
    await expect(h.scopes.scope.workspace.readFile(big)).rejects.toMatchObject({
      code: 'tool.invalid_input',
      detail: expect.stringContaining(`${MAX_WHOLE_READ_BYTES + 1} bytes`),
    });
    // edit_file never loads more than it could write back.
    const edit = await run('edit_file', {
      path: 'big.log',
      edits: [{ old_string: 'first', new_string: 'one' }],
    });
    expect(edit.status).toBe('failed');
    // A text file larger than the cap is still readable page by page.
    const text = join(root, 'long.txt');
    writeFileSync(text, Array.from({ length: 3_000 }, (_, i) => `line ${i + 1}`).join('\n'));
    const out = await run('read_file', { path: 'long.txt', offset_line: 2_999, limit_lines: 5 });
    expect(json(out.modelResult)).toMatchObject({
      content: 'line 2999\nline 3000',
      total_lines: 3_000,
    });
  });
});

describe('read ledger (adv-m3 tools #24)', () => {
  it('keeps at most LEDGER_FILES_PER_SESSION files per session and LEDGER_SESSIONS sessions', () => {
    const ledger = createReadLedger();
    for (let i = 0; i <= LEDGER_FILES_PER_SESSION; i += 1) ledger.record('ses_1', `/f${i}`, i);
    expect(ledger.readAt('ses_1', '/f0')).toBeNull();
    expect(ledger.readAt('ses_1', `/f${LEDGER_FILES_PER_SESSION}`)).toBe(LEDGER_FILES_PER_SESSION);
    for (let i = 0; i <= LEDGER_SESSIONS; i += 1) ledger.record(`ses_${i + 2}`, '/x', 1);
    expect(ledger.readAt('ses_1', `/f${LEDGER_FILES_PER_SESSION}`)).toBeNull();
  });
});
