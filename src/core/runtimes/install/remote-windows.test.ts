import { expect, it } from 'vitest';
import { findOnWindows, type RemoteWindows } from './remote-windows';

const NPM = 'C:\\Users\\ada\\AppData\\Roaming\\npm';
const shim = (target: string) =>
  [
    ...['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL'],
    ...['CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"'],
    ...[') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', ''],
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
    '',
  ].join('\r\n');

/** A host with these files, and the folders of its search path in this order. */
function host(files: Record<string, string>): RemoteWindows {
  const search = ['C:\\bin', NPM];
  const nothing = () => Promise.resolve();
  return {
    find: (names) =>
      Promise.resolve(
        names
          .flatMap((name) => search.map((folder) => `${folder}\\${name}`))
          .find((path) => path in files) ?? null,
      ),
    file: (path) => Promise.resolve(path in files ? { path, stamp: `of ${path}` } : null),
    read: (path) => Promise.resolve(Buffer.from(files[path] ?? '')),
    ...{ folder: nothing, erase: nothing, sweep: nothing },
  };
}
const own = (path: string) => path.startsWith('C:\\Users\\ada\\koda\\');
const JS = 'node_modules\\@openai\\codex\\bin\\codex.js';

it('L05 §5.4 on a Windows host: starts a program, and what an npm shim names', async () => {
  const files = {
    'C:\\bin\\node.exe': '',
    'C:\\bin\\claude.exe': '',
    [`${NPM}\\claude.cmd`]: shim('node_modules\\other.js'),
    [`${NPM}\\codex.cmd`]: shim(JS),
    [`${NPM}\\${JS}`]: '',
  };
  expect(await findOnWindows(host(files), 'claude', own)).toEqual({
    path: 'C:\\bin\\claude.exe',
    stamp: 'of C:\\bin\\claude.exe',
  });
  const codex = await findOnWindows(host(files), 'codex', own);
  expect(codex).toMatchObject({
    path: `${NPM}\\codex.cmd`,
    launch: ['C:\\bin\\node.exe', `${NPM}\\${JS}`],
  });
  expect(await findOnWindows(host(files), `${NPM}\\codex.cmd`, own)).toEqual(codex);
  expect(await findOnWindows(host(files), 'gemini', own)).toBe('none');
});

it.each([
  ['a batch file of somebody', { [`${NPM}\\codex.cmd`]: '@echo off\r\ncalc.exe\r\n' }],
  ['a shim without its target', { 'C:\\bin\\node.exe': '', [`${NPM}\\codex.cmd`]: shim(JS) }],
  ['a shim without a Node', { [`${NPM}\\codex.cmd`]: shim(JS), [`${NPM}\\${JS}`]: '' }],
])('L05 §5.4 on a Windows host: never runs %s', async (_, files) => {
  expect(await findOnWindows(host(files), 'codex', own)).toBe('blocked');
});

it('L05 §5.4 on a Windows host: what an agent can write there is no program of the user', async () => {
  const path = 'C:\\Users\\ada\\koda\\claude.exe';
  expect(await findOnWindows(host({ [path]: '' }), path, own)).toBe('blocked');
});
