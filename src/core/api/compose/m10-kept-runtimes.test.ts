import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keptRuntimes } from './m10-kept-runtimes';

describe.skipIf(process.platform === 'win32')('the runtimes a desktop left on a host', () => {
  let koda: string;
  let space: string;
  beforeEach(() => {
    koda = mkdtempSync(join(tmpdir(), 'koda-kept-'));
    space = join(koda, 'n/SPACE');
    mkdirSync(join(space, 'data'), { recursive: true });
  });
  afterEach(() => {
    rmSync(koda, { recursive: true, force: true });
  });
  const kept = (kind: 'node' | 'uv') => keptRuntimes(join(space, 'data'))(kind);
  const names = (text: string) => writeFileSync(join(space, 'runtimes'), text);
  function place(name: string, program: string) {
    const folder = join(koda, 'runtime', name);
    mkdirSync(join(folder, 'bin'), { recursive: true });
    writeFileSync(join(folder, program), '');
    writeFileSync(join(folder, '.complete'), 'digest\n');
    return folder;
  }

  it('are the ones that the file of its namespace names', () => {
    expect(kept('node')).toBeUndefined();
    const node = place('node-26.15.0', 'bin/node');
    const uv = place('uv-0.13.16', 'uv');
    expect(kept('node')).toBeUndefined();
    names('uv-0.13.16\nnode-26.15.0\n');
    expect(kept('node')).toEqual({ command: join(node, 'bin/node'), version: '26.15.0' });
    expect(kept('uv')).toEqual({ command: join(uv, 'uv'), version: '0.13.16' });
  });

  it('L24b §5.34: have their program at the top on a Windows host', () => {
    const node = place('node-26.15.0', 'node.exe');
    const uv = place('uv-0.13.16', 'uv.exe');
    names('node-26.15.0\nuv-0.13.16\n');
    const there = keptRuntimes(join(space, 'data'), 'win32');
    expect(there('node')).toEqual({ command: join(node, 'node.exe'), version: '26.15.0' });
    expect(there('uv')).toEqual({ command: join(uv, 'uv.exe'), version: '0.13.16' });
    expect(kept('node')).toBeUndefined();
  });

  it('are not a half one, a link or a name that leads elsewhere', () => {
    const outside = place('outside', 'bin/node');
    names('node-../outside\nnode-26.15.0/../outside\nnode-26.15.0');
    expect(kept('node')).toBeUndefined();
    const node = place('node-26.15.0', 'bin/node');
    expect(kept('node')).toBeDefined();
    rmSync(join(node, '.complete'));
    expect(kept('node')).toBeUndefined();
    writeFileSync(join(node, '.complete'), 'digest\n');
    rmSync(join(node, 'bin/node'));
    symlinkSync(join(outside, 'bin/node'), join(node, 'bin/node'));
    expect(kept('node')).toBeUndefined();
    rmSync(join(node, 'bin/node'));
    writeFileSync(join(node, 'bin/node'), '');
    rmSync(join(space, 'runtimes'));
    symlinkSync(join(outside, 'list'), join(space, 'runtimes'));
    writeFileSync(join(outside, 'list'), 'node-26.15.0');
    expect(kept('node')).toBeUndefined();
  });
});
