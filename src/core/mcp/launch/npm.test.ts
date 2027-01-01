import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sha256Hex } from '../../workspace';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';

it.skipIf(process.platform === 'win32')(
  'L15 AC 1 persists a reviewed npx lock and starts only after consent, reusing verified files',
  async ({ onTestFinished }) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
    const lock = {
      packages: {
        'node_modules/example': {
          version: '1.2.0',
          integrity,
          resolved: 'https://registry.npmjs.org/example/1.2.0.tgz',
        },
      },
    };
    const calls = join(h.home, 'installs');
    const node = join(h.home, 'node');
    h.env.PATH = h.home;
    await writeFile(
      node,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo v22.0.0; exit 0; fi',
        'if [ "$2" = "--version" ]; then echo 10.0.0; exit 0; fi',
        'case "$1" in',
        '*npm-cli.js)',
        'echo "$@" >> "' + calls + '"',
        '/bin/mkdir -p node_modules/example',
        'echo \'{"bin":"index.js"}\' > node_modules/example/package.json',
        '/bin/cp "' + h.script + '" node_modules/example/index.js',
        "echo '" + JSON.stringify(lock) + "' > package-lock.json;;",
        '*) exec "' + process.execPath + '" "$@";;',
        'esac',
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    h.transport.send.mockResolvedValue(Response.json({ version: '1.2.0', dist: { integrity } }));
    h.locks.put.mockImplementation(async (bytes: Buffer) => {
      const id = sha256Hex(bytes);
      h.db.conn
        .prepare(
          "INSERT INTO blobs(id,size_bytes,mime,created_at) VALUES(?,?,'application/json',0)",
        )
        .run(id, bytes.length);
      h.locks.get.mockResolvedValue(bytes);
      return id;
    });
    const { value } = await h.m.createServer(
      { ...h.draft, launch: { kind: 'binary', command: 'npx' }, args: ['-y', 'example'] },
      desktop,
    );
    const id = value.id;
    expect(h.db.conn.prepare('SELECT * FROM mcp_servers WHERE id=?').get(id)).toMatchObject({
      launch_kind: 'npm',
      package_version: '1.2.0',
      package_integrity: integrity,
      lock_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    await expect(h.m.acquire(id, 'preview')).rejects.toMatchObject({
      code: 'mcp.consent_required',
    });
    expect(h.peers).toHaveLength(0);
    await h.m.consent({ id, configHash: value.configHash }, desktop);
    const lease = await h.m.acquire(id, 'preview');
    lease.release();
    await h.m.stop({ id }, desktop);
    expect(h.peers).toHaveLength(1);
    const log = await readFile(calls, 'utf8');
    expect(log).toContain('--ignore-scripts');
    expect(log).not.toContain('npm-cli.js ci');
    h.locks.get.mockResolvedValue(Buffer.from('corrupt'));
    await expect(h.m.acquire(id, 'preview')).rejects.toMatchObject({ code: 'mcp.install_failed' });
  },
);
