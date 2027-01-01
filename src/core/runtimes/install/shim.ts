import { readFileSync } from 'node:fs';
import here, { type win32 } from 'node:path';

const MAX_BYTES = 4096;
const head =
  '@ECHO off\nGOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n';
const node =
  '\nIF EXIST "%dp0%\\node.exe" (\n  SET "_prog=%dp0%\\node.exe"\n) ELSE (\n  SET "_prog=node"\n' +
  '  SET PATHEXT=%PATHEXT:;.JS;=;%\n)\n\n' +
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ';
const TARGET = /^((?:--[\w-]+(?:=[\w.,:/-]+)? )*) *"%dp0%\\(node_modules\\[\w@.+\\ -]+)" +%\*\n$/;

export interface NpmShim {
  /** A script runs in the `node.exe` beside the shim, or else in the one on the search path. */
  node: string | null;
  args: string[];
  target: string;
}

/**
 * Read the target of the `.cmd` file that npm writes for a global package (cmd-shim 7.0.0), so it
 * starts without `cmd.exe`. Any other batch file gives `null`. Batch files are never run (R4064).
 */
export function npmShim(
  path: string,
  /** The file and the rules of its paths, when it is on another computer. */
  bytes: Buffer = readFileSync(path),
  { dirname, join }: Pick<typeof win32, 'dirname' | 'join'> = here,
): NpmShim | null {
  if (bytes.length > MAX_BYTES) return null;
  const text = bytes.toString('utf8').replaceAll('\r\n', '\n');
  if (!text.startsWith(head)) return null;
  const rest = text.slice(head.length);
  const script = rest.startsWith(node);
  const match = TARGET.exec(script ? rest.slice(node.length) : rest);
  if (!match?.[2]) return null;
  const parts = match[2].split('\\');
  const args = (match[1] ?? '').split(' ').filter(Boolean);
  if (parts.some((part) => !part || /^\.+$/.test(part))) return null;
  // Without an interpreter the target must start by itself.
  if (!script && (args.length || !/\.exe$/i.test(match[2]))) return null;
  const dir = dirname(path);
  return { node: script ? join(dir, 'node.exe') : null, args, target: join(dir, ...parts) };
}
