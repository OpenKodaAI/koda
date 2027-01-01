import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { caller } from './fixture';
import { createRuntimeInstalls } from './index';
import { installFixture, kind } from './install-fixture';
import { npmShim } from './shim';

const current = installFixture(migratedTestDb);
const windows = process.platform === 'win32';
const crlf = (lines: string[]) => lines.map((line) => line + '\r\n').join('');
const head = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
];
/** The text cmd-shim 7.0.0 writes, the version inside the npm of Node 22 and 24. */
const script = (target: string, args = '') =>
  crlf([
    ...head,
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ${args} "%dp0%\\${target}" %*`,
  ]);
const native = (target: string) => crlf([...head, `"%dp0%\\${target}"   %*`]);

const peer = `
if (process.argv[2] === '--version') console.log('2.1.351 (Claude Code)');
if (process.argv[2] === '--help') console.log('--effort auth status');
if (process.argv[2] === 'auth') console.log(JSON.stringify({ loggedIn: true, email: 'a@example.test' }));
`;

/** A global npm prefix as `npm install -g` leaves it. Its folder holds what cmd would run. */
function prefix(npm: string, text: string, target: string, content: string) {
  const file = join(npm, 'node_modules', '@vendor', 'cli', target);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, { mode: 0o700 });
  writeFileSync(join(npm, 'claude'), '#!/bin/sh\n', { mode: 0o700 });
  writeFileSync(join(npm, 'claude.ps1'), '#!/usr/bin/env pwsh\n', { mode: 0o700 });
  const shim = join(npm, 'claude.cmd');
  writeFileSync(shim, text, { mode: 0o700 });
  return { shim, file };
}

/** The path as the file picker hands it over. */
function picked(path: string) {
  const [grant] = current().deps.grants.grant([{ kind: 'file', path }], caller.clientId);
  if (!grant) throw new Error('no grant');
  return grant;
}

function installsFor(npm: string) {
  const { deps, dir } = current();
  const nodes = join(dir.path, 'nodejs');
  mkdirSync(nodes);
  // The real interpreter on Windows. Elsewhere a file with the name Windows would look for.
  if (!windows)
    writeFileSync(join(nodes, 'node.exe'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, {
      mode: 0o700,
    });
  const PATH = [npm, windows ? dirname(process.execPath) : nodes].join(delimiter);
  return createRuntimeInstalls({
    ...deps,
    platform: 'win32',
    discovery: 'path',
    env: {
      ...deps.env,
      PATH,
      ...(windows ? { USERPROFILE: dir.path, SystemRoot: process.env.SystemRoot ?? '' } : {}),
    },
  });
}

it('L05 §5.3 R4064: the CLI that npm installs on Windows is found and signs in without cmd.exe', async () => {
  const { dir, t } = current();
  const npm = join(dir.path, 'npm');
  mkdirSync(npm);
  const target = 'node_modules\\@vendor\\cli\\bin\\cli.js';
  const { shim } = prefix(npm, script(target), 'bin/cli.js', peer);
  const installs = installsFor(npm);
  try {
    await installs.service.detect({ kind }, caller);
    expect((await installs.service.list({}, caller)).find((v) => v.kind === kind)).toMatchObject({
      installed: true,
      supported: true,
      version: '2.1.351',
    });
    expect(
      t.db.conn.prepare('select path from runtime_installs where kind=?').pluck().get(kind),
    ).toMatch(/claude\.cmd$/);
    await installs.service.setPath({ kind, path: picked(shim) }, caller);
    await installs.service.setFlag({ kind, enabled: true, disclosureVersion: 1 }, caller);
    const { value } = await installs.service.addLogin({ runtime: kind, isolated: true }, caller);
    await installs.providers.probe(value.credentialId);
    expect(
      t.db.conn
        .prepare('select status from provider_credentials where id=?')
        .pluck()
        .get(value.credentialId),
    ).toBe('ok');
    const revision = installs.facts(value.credentialId, null).revision;
    expect(revision).toBeTruthy();
    writeFileSync(join(npm, ...target.split('\\')), peer + '\n// replaced\n');
    expect(() => installs.facts(value.credentialId, null)).toThrow(
      expect.objectContaining({ code: 'runtime.not_executable' }),
    );
  } finally {
    installs.close();
  }
});

it('L05 §5.3 R4064: a batch file that npm did not write is refused, not run', async () => {
  const { dir, deps } = current();
  const npm = join(dir.path, 'npm');
  mkdirSync(npm);
  const marker = join(dir.path, 'ran');
  const { shim } = prefix(npm, `@echo off\r\necho x > "${marker}"\r\n`, 'cli.js', peer);
  const installs = installsFor(npm);
  try {
    await expect(
      installs.service.setPath({ kind, path: picked(shim) }, caller),
    ).rejects.toMatchObject({
      code: 'runtime.not_executable',
    });
    expect(existsSync(marker)).toBe(false);
    // An npm shim cannot lead into the workspace either.
    const work = join(deps.workspaceFolder(), 'cli');
    mkdirSync(work);
    writeFileSync(join(work, 'cli.js'), peer, { mode: 0o700 });
    symlinkSync(work, join(npm, 'node_modules', 'linked'), 'junction');
    writeFileSync(shim, script('node_modules\\linked\\cli.js'));
    await expect(
      installs.service.setPath({ kind, path: picked(shim) }, caller),
    ).rejects.toMatchObject({
      code: 'runtime.not_executable',
    });
  } finally {
    installs.close();
  }
});

it('L05 §5.3 R4064: reads only the two shapes that cmd-shim writes', () => {
  const { dir } = current();
  const path = join(dir.path, 'cli.cmd');
  const read = (text: string) => {
    writeFileSync(path, text);
    return npmShim(path);
  };
  const at = (...parts: string[]) => join(dir.path, 'node_modules', ...parts);
  expect(
    read(script('node_modules\\a\\cli.js', '--no-warnings --max-old-space-size=8192')),
  ).toEqual({
    node: join(dir.path, 'node.exe'),
    args: ['--no-warnings', '--max-old-space-size=8192'],
    target: at('a', 'cli.js'),
  });
  expect(read(native('node_modules\\@a\\b\\bin\\claude.exe'))).toEqual({
    node: null,
    args: [],
    target: at('@a', 'b', 'bin', 'claude.exe'),
  });
  for (const text of [
    native('node_modules\\a\\run.cmd'),
    script('..\\outside\\cli.js'),
    script('node_modules\\..\\..\\cli.js'),
    script('node_modules\\a\\cli.js" & calc & "x'),
    script('node_modules\\a\\cli.js', '%EVIL%'),
    script('node_modules\\a\\cli.js').replace('_prog=node"', '_prog=python"'),
    script('node_modules\\a\\cli.js') + 'calc\r\n',
    'calc\r\n' + script('node_modules\\a\\cli.js'),
    script('node_modules\\a\\cli.js') + ' '.repeat(5000),
  ])
    expect(read(text), text).toBeNull();
});
