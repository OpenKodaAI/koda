import { linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../../src/core/kernel/testing';
import { pathFor, run, windows } from './program';

const REQUEST = 'protocol=https\nhost=git.example\npath=owner/repo\n';
const ANSWER = 'username=x\npassword=not-a-secret\n\n';

function folder(pipe: string) {
  const dir = tempDir('koda-git-');
  onTestFinished(dir.cleanup);
  const path = join(dir.path, 'call');
  mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(path, 'pipe'), pipe, { mode: 0o600 });
  return path;
}

/** Only Windows has the pipes of Windows, so wine cannot reach a server of this process. */
const native = process.platform === 'win32';

describe.skipIf(!windows)('koda-git-credential', () => {
  it('checks itself', async () => {
    const { code, out } = await run('koda-git-credential', ['selftest'], '');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ helper: 'koda-git-credential', protocol: 1 });
  });

  it('keeps nothing that Git wants to store or erase', async () => {
    for (const word of ['store', 'erase', 'other'])
      expect(await run('koda-git-credential', ['C:\\none', word], REQUEST)).toEqual({
        code: 0,
        out: '',
        err: '',
      });
  });

  it('says nothing without a pipe of Koda', async () => {
    const refused = { code: 1, out: '', err: '' };
    for (const name of [
      'koda-git-missing',
      'other-pipe',
      'koda-git-',
      'koda-git-a\\b',
      'koda-git-a\n',
      '',
      'koda-git-' + 'a'.repeat(200),
    ])
      expect(
        await run('koda-git-credential', [pathFor(folder(name)), 'get'], REQUEST),
        name,
      ).toEqual(refused);
    const linked = folder('koda-git-a');
    linkSync(join(linked, 'pipe'), join(linked, 'second'));
    expect(await run('koda-git-credential', [pathFor(linked), 'get'], REQUEST)).toEqual(refused);
    for (const args of [[], ['get'], ['relative', 'get'], ['C:\\none', 'get', 'more']])
      expect((await run('koda-git-credential', args, REQUEST)).code, args.join(' ')).toBe(1);
  });

  it.skipIf(!native)('L20 §5.6 hands the request on and copies the answer', async () => {
    const name = 'koda-git-' + String(process.pid);
    let request = '';
    const server: Server = createServer((socket: Socket) => {
      socket.setEncoding('utf8');
      socket.on('error', () => undefined);
      socket.on('data', (text: string) => {
        request += text;
        if (request.endsWith('\n\n')) socket.end(ANSWER);
      });
    });
    await new Promise<void>((done) => server.listen('\\\\.\\pipe\\' + name, done));
    onTestFinished(() => void server.close());
    expect(await run('koda-git-credential', [folder(name), 'get'], REQUEST)).toEqual({
      code: 0,
      out: ANSWER,
      err: '',
    });
    expect(request).toBe(REQUEST + '\n\n');
  });
});
