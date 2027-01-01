import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { it, expect } from 'vitest';
import { confined } from '../../../../test/fixtures/mcp-launch/confined';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { sha256Hex } from '../../workspace';

it.skipIf(process.platform === 'win32')(
  'L15 AC 31, L15 AC 34: confined wheel can read only its selected managed interpreter',
  async (ctx) => {
    const fixture = await confined(ctx);
    if (!fixture) return;
    const { h, m } = fixture;
    const tools = join(h.home, 'tools');
    h.env.PATH = [tools, h.env.PATH].filter(Boolean).join(delimiter);
    const python = join(h.root, 'runtime', 'python');
    const base = join(python, 'cpython-3.13.1');
    await mkdir(tools);
    await mkdir(join(base, 'bin'), { recursive: true });
    const library = join(base, 'library');
    const sibling = join(python, 'sibling');
    await writeFile(library, 'runtime-ready\n');
    await writeFile(sibling, 'private\n');
    await writeFile(
      join(base, 'bin', 'python3'),
      [
        '#!/bin/sh',
        'read -r line < "' + library + '" || exit 3',
        'if read -r other < "' + sibling + '"; then exit 4; fi',
        'if echo changed >> "' + library + '"; then exit 5; fi',
        'echo "$line"',
        'read -r wait',
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    await writeFile(
      join(tools, 'uv'),
      [
        '#!/bin/sh',
        'if [ "$1" = --version ]; then echo "uv 0.11.0"; exit 0; fi',
        'if [ "$2" = compile ]; then',
        'echo "example==1.2 --hash=sha256:' + 'e'.repeat(64) + '" > requirements.txt',
        'elif [ "$1" = venv ]; then',
        '/bin/mkdir -p .venv/bin',
        '/bin/ln -s "$UV_PYTHON_INSTALL_DIR/cpython-3.13.1/bin/python3" .venv/bin/python',
        "echo '#!/bin/sh' > .venv/bin/example",
        'echo "exec \\"$PWD/.venv/bin/python\\"" >> .venv/bin/example',
        '/bin/chmod 700 .venv/bin/example',
        'fi',
        '',
      ].join('\n'),
      { mode: 0o700 },
    );
    h.locks.put.mockImplementation(async (bytes: Buffer) => {
      const id = sha256Hex(bytes);
      h.db.conn
        .prepare("INSERT INTO blobs(id,size_bytes,mime,created_at) VALUES(?,?,'text/plain',0)")
        .run(id, bytes.length);
      h.locks.get.mockResolvedValue(bytes);
      return id;
    });
    const { value: s } = await m.createServer(
      {
        ...h.draft,
        sandbox: true,
        launch: { kind: 'pypi', name: 'example', version: '1.2' },
        args: [],
      },
      desktop,
    );
    await m.consent({ id: s.id, configHash: s.configHash }, desktop);
    const lease = await m.acquire(s.id, 'preview');
    const peer = h.peers[0];
    if (peer?.transport !== 'stdio') throw new Error('missing peer');
    const output = await new Promise<string>((resolve) => {
      peer.child.stdout?.once('data', (b) => resolve(String(b).trim()));
      void peer.child.exited.then((r) => resolve('exit ' + r.exitCode));
    });
    lease.release();
    expect(output).toBe('runtime-ready');
    expect(await readFile(library, 'utf8')).toBe('runtime-ready\n');
  },
);
