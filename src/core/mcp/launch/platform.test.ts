import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { confined } from '../../../../test/fixtures/mcp-launch/confined';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';

it.skipIf(process.platform === 'win32')(
  'L15 AC 31 confines a supervised server to its own data directory',
  async (ctx) => {
    const fixture = await confined(ctx);
    if (!fixture) return;
    const { h, m } = fixture;
    const forbidden = join(h.home, 'other.txt');
    const source = `
      const fs = require('node:fs');
      function write(path) {
        try { fs.appendFileSync(path, 'attempt'); return true; }
        catch { return false; }
      }
      fs.writeFileSync('permitted.txt', 'ok');
      const result = { created:write(process.argv[2]), modified:write(__filename) };
      process.stdout.write(JSON.stringify(result));
      process.stdin.resume();
    `;
    await writeFile(h.script, source);
    const { value: s } = await m.createServer(
      { ...h.draft, sandbox: true, args: [h.script, forbidden] },
      desktop,
    );
    await m.consent({ id: s.id, configHash: s.configHash }, desktop);
    const lease = await m.acquire(s.id, 'preview');
    const peer = h.peers[0];
    if (peer?.transport !== 'stdio') throw new Error('missing peer');
    const result = await new Promise<string>((resolve) => {
      peer.child.stdout?.once('data', (b) => resolve(String(b)));
      void peer.child.exited.then(() => resolve('exit'));
    });
    expect(result).not.toBe('exit');
    // A new path can live only in bubblewrap's private tmpfs. The script is a real mount.
    expect(result).toMatch(/^\{"created":(?:true|false),"modified":false\}$/);
    if (process.platform === 'darwin') expect(result).toContain('"created":false');
    expect(await readFile(h.script, 'utf8')).toBe(source);
    expect(existsSync(forbidden)).toBe(false);
    expect(await readFile(join(h.root, 'data', s.id, 'permitted.txt'), 'utf8')).toBe('ok');
    lease.release();
  },
);
it.skipIf(process.platform !== 'win32')(
  'L15 AC 2 passes the arguments of a batch file as they are on Windows',
  async ({ onTestFinished }) => {
    const h = await harness();
    onTestFinished(h.cleanup);
    const cmd = join(h.home, 'fixture & spaces.cmd');
    await writeFile(
      cmd,
      `@"${process.execPath}" -p "JSON.stringify(process.argv.slice(1))" -- %*\r\n`,
    );
    const args = [
      'a & echo bad > injected.txt %PATH%',
      '!x!',
      '^1.2',
      'a" & echo bad > injected.txt',
    ];
    const { value: s } = await h.m.createServer(
      { ...h.draft, launch: { kind: 'binary', command: cmd }, args },
      desktop,
    );
    await h.m.consent({ id: s.id, configHash: s.configHash }, desktop);
    const lease = await h.m.acquire(s.id, 'preview');
    const peer = h.peers[0];
    if (peer?.transport !== 'stdio') throw new Error('missing peer');
    let output = '';
    peer.child.stdout?.on('data', (chunk) => (output += String(chunk)));
    const status = await peer.child.exited;
    expect(status.exitCode).toBe(0);
    expect(JSON.parse(output)).toEqual(args);
    expect(existsSync(join(h.root, 'data', s.id, 'injected.txt'))).toBe(false);
    lease.release();
  },
);
