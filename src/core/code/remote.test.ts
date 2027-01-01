import { access, cp, readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { createKnowledgeGit } from './index';
import { collect, commit, gitFixture, putBlob } from './testing';

const url = 'https://forge.invalid/org/project.git';
const grant = { host: 'forge.invalid', port: 443, address: '8.8.8.8' };

async function setup() {
  const kernel = migratedTestDb();
  try {
    const t = await gitFixture(kernel, process.env);
    const { git, d } = t;
    await git.init('sha256', async () => {});
    const blob = await putBlob(git, 'one');
    const first = await commit(git, ['100644 blob ' + blob + '\tinitial.md']);
    let head = first;
    const transfers: string[][] = [];
    const exec = d.workspace.exec.bind(d.workspace);
    d.workspace.exec = async (file, args, options) => {
      if (options.env.GIT_ALLOW_PROTOCOL !== 'https') return exec(file, args, options);
      transfers.push([...args]);
      const repo = join(options.cwd, 'repo');
      if (args.includes('clone')) {
        await cp(git.repo, repo, { recursive: true });
      } else if (args.includes('fetch')) {
        const prior = join(git.repo, 'objects', first.slice(0, 2), first.slice(2));
        await cp(join(git.repo, 'objects'), join(repo, 'objects'), {
          recursive: true,
          filter: (path) => head === first || path !== prior,
        });
        await writeFile(join(repo, 'FETCH_HEAD'), head + '\t\tfixture\n');
      } else throw new Error('unexpected transfer');
      return {
        pid: 1,
        pgid: 1,
        output: (async function* () {
          yield new Uint8Array();
        })(),
        exited: Promise.resolve({ exitCode: 0, signal: null }),
        kill() {},
        write() {},
        endInput() {},
      };
    };
    d.authorize = async () => grant;
    const reader = createKnowledgeGit(d);
    const input = { ...t.input, source: { url } };
    const cache = join(d.cacheRoot, 'agents', input.agentId, 'repos', input.itemId);
    return {
      ...t,
      reader,
      first,
      transfers,
      input,
      cache,
      close: kernel.close,
      async advance() {
        const next = await putBlob(git, 'two');
        head = await commit(git, ['100644 blob ' + next + '\tnext.md'], first);
        return head;
      },
    };
  } catch (error) {
    kernel.close();
    throw error;
  }
}

describe('L13 AC 19: protected shallow HTTPS sync with a synthetic transport', () => {
  it('pins every transfer, ignores cached configuration, diffs revisions and debits the published cache', async () => {
    const t = await setup();
    try {
      const { reader, input, usage } = t;
      const initial = await reader.read(input);
      expect(initial.revision).toBe(t.first);
      expect(reader.pathsHeldOpen(input.agentId)).toContain(t.cache);
      expect(usage.held).toBeGreaterThan(0);
      expect(await collect(initial.files)).toEqual([
        { name: 'initial.md', bytes: Buffer.from('one') },
      ]);
      expect(usage.cache).toBeGreaterThan(0);
      expect(usage.held + usage.workspace).toBe(0);
      const config = join(t.cache, 'config');
      const original = await readFile(config);
      expect(original.toString()).not.toContain(url);
      // Keep accounting stable while replacing the entire config with invalid input.
      await writeFile(config, Buffer.alloc(original.byteLength, 0x58));
      const next = await t.advance();
      const delta = await reader.read({ ...input, previous: t.first });
      expect(delta.revision).toBe(next);
      expect(delta.removed).toEqual(['initial.md']);
      expect(await collect(delta.files)).toEqual([{ name: 'next.md', bytes: Buffer.from('two') }]);
      await expect(
        access(join(t.cache, 'objects', t.first.slice(0, 2), t.first.slice(2))),
      ).rejects.toMatchObject({ code: 'ENOENT' });
      expect(t.transfers.map((args) => (args.includes('clone') ? 'clone' : 'fetch'))).toEqual([
        'clone',
        'fetch',
      ]);
      for (const args of t.transfers) {
        expect(args).toEqual(
          expect.arrayContaining([
            '--depth=1',
            '--filter=blob:limit=1m',
            '--no-recurse-submodules',
            'http.followRedirects=false',
            'http.curloptResolve=forge.invalid:443:8.8.8.8',
            'http.proxy=',
            'http.sslVerify=true',
            'credential.helper=',
            'protocol.file.allow=never',
          ]),
        );
        expect(args[args.indexOf('--end-of-options') + 1]).toBe(url);
      }
      await reader.remove(input.agentId, input.itemId);
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 0 });
      await expect(access(t.cache)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      t.close();
    }
  });

  it('requires exact accounts and releases a helper on every transfer, including a refused pin', async () => {
    const t = await setup();
    try {
      const accountId = t.d.ids.next('acc');
      const request = { ...t.input, source: { url, accountId }, ref: 'refs/heads/test' };
      await expect(t.reader.read(request)).rejects.toMatchObject({
        code: 'integrations.account_expired',
      });
      let disposed = 0;
      const helperPath = join(t.root, 'private-helper');
      await writeFile(helperPath, '', { mode: 0o700 });
      const credential = {
        accountId,
        helperPath,
        dispose() {
          disposed++;
        },
      };
      t.d.authorize = async () => ({ ...grant, address: '127.0.0.1', credential });
      await expect(t.reader.read(request)).rejects.toMatchObject({ code: 'net.ssrf_blocked' });
      expect(disposed).toBe(1);
      expect(t.transfers.length).toBe(0);
      t.d.authorize = async () => ({ ...grant, credential });
      const response = await t.reader.read(request);
      await collect(response.files);
      expect(t.transfers).toHaveLength(2);
      expect(disposed).toBe(3);
      expect(t.transfers[1]?.slice(-2)).toEqual([url, request.ref]);
      expect(t.transfers[1]?.filter((arg) => arg.startsWith('credential.helper='))).toHaveLength(2);
      expect(t.transfers[1]).toContain('credential.useHttpPath=true');
    } finally {
      t.close();
    }
  });

  it('discards abandoned or over-quota transfers and never publishes incomplete metadata', async () => {
    const t = await setup();
    try {
      const { reader, input, usage } = t;
      const initial = await reader.read(input);
      for await (const file of initial.files) {
        expect(file.name).toBe('initial.md');
        break;
      }
      await expect(access(t.cache)).rejects.toMatchObject({ code: 'ENOENT' });
      t.d.quota.reserve = (_id, n) => {
        if (n > 0) throw new KodaError('storage.quota_exceeded');
        return { release() {} };
      };
      await expect(reader.read(input)).rejects.toMatchObject({ code: 'storage.quota_exceeded' });
      expect(usage).toEqual({ held: 0, workspace: 0, cache: 0 });
      await expect(access(t.cache)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(reader.pathsHeldOpen(input.agentId)).toEqual([]);
    } finally {
      t.close();
    }
  });

  it('reconciles a complete tree after storage evicts the prior commit', async () => {
    const t = await setup();
    try {
      const initial = await t.reader.read(t.input);
      await collect(initial.files);
      const path = join(t.cache, 'objects', t.first.slice(0, 2), t.first.slice(2));
      const bytes = (await stat(path)).size;
      await unlink(path);
      t.d.db.write((tx) => t.d.quota.applyDelta(tx, t.input.agentId, { cache: -bytes }));
      const next = await t.advance();
      const fresh = await t.reader.read({ ...t.input, previous: t.first });
      expect(fresh.revision).toBe(next);
      expect(fresh.removed).toBeUndefined();
      expect(await collect(fresh.files)).toEqual([{ name: 'next.md', bytes: Buffer.from('two') }]);
      await t.reader.remove(t.input.agentId, t.input.itemId);
      expect(t.usage).toEqual({ held: 0, workspace: 0, cache: 0 });
    } finally {
      t.close();
    }
  });
});
