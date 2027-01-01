import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve, win32 } from 'node:path';
import type { McpLaunch, McpServerDraft } from '@koda/contracts/entities/mcp';
import { KodaError } from '../../kernel';

export function invalid(): never {
  throw new KodaError('mcp.invalid_config');
}
type Args = NonNullable<McpServerDraft['args']>;
export function normalizeLaunch(launch: McpLaunch, args: Args): { launch: McpLaunch; args: Args } {
  if (launch.kind !== 'binary') return { launch, args };
  const name = win32
    .basename(launch.command)
    .toLowerCase()
    .replace(/\.(exe|cmd)$/, '');
  if (name !== 'npx' && name !== 'uvx') return { launch, args };
  const index = name === 'npx' && (args[0] === '-y' || args[0] === '--yes') ? 1 : 0;
  const spec = args[index];
  if (typeof spec !== 'string' || spec.startsWith('-')) invalid();
  const at = name === 'npx' ? spec.lastIndexOf('@') : spec.indexOf('==');
  const version = at > 0 ? spec.slice(at + (name === 'npx' ? 1 : 2)) : undefined;
  return {
    launch: {
      kind: name === 'npx' ? 'npm' : 'pypi',
      name: at > 0 ? spec.slice(0, at) : spec,
      version,
    },
    args: args.slice(index + 1),
  };
}
export function runsShell(command: string, args: Args) {
  return (
    /^(?:sh|bash|zsh|fish|dash|ksh|csh|tcsh|cmd|powershell|pwsh)(?:\.exe)?$/i.test(
      win32.basename(command),
    ) && args.some((arg) => typeof arg === 'string' && /^(?:-c|\/c|-command)$/i.test(arg))
  );
}

export function npmShim(file: string, content: string) {
  const wrapped = /"%_prog%"\s+"%dp0%[\\/]([^"\r\n%]+)"\s+%\*\s*$/i.exec(content)?.[1];
  return wrapped ? win32.resolve(win32.dirname(file), wrapped) : undefined;
}

export async function executable(name: string, path: string) {
  if (name.includes('\0')) invalid();
  const paths = isAbsolute(name)
    ? [name]
    : path
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, name));
  const suffixes =
    process.platform === 'win32' && !win32.extname(name) ? ['.exe', '.cmd', '.bat'] : [''];
  for (const base of paths)
    for (const suffix of suffixes) {
      const file = base + suffix;
      try {
        await access(file, constants.X_OK);
        if ((await stat(file)).isFile()) return await realpath(file);
      } catch {
        continue;
      }
    }
  return undefined;
}

export async function resolveBinary(command: string, args: Args, path: string) {
  const file = await executable(command, path);
  if (!file) invalid();
  if (
    process.platform === 'win32' &&
    /\.(cmd|bat)$/i.test(file) &&
    (await stat(file)).size < 64 * 1024
  ) {
    const script = npmShim(file, await readFile(file, 'utf8'));
    if (script) {
      const node = await executable('node', path);
      if (!node)
        throw new KodaError('mcp.runtime_missing', {
          params: { tool: 'node', offerManaged: 'true' },
        });
      return { command: node, args: [script, ...args] };
    }
  }
  return { command: file, args };
}
export async function fileHash(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
export async function binaryPins(command: string, args: Args, cwd: string) {
  const files = [];
  for (const arg of args) {
    if (typeof arg !== 'string' || !arg) continue;
    const path = resolve(cwd, arg);
    const info = await stat(path).catch((e: NodeJS.ErrnoException) => {
      if (['ENOENT', 'ENAMETOOLONG', 'ENOTDIR', 'EINVAL'].includes(e.code ?? '')) return undefined;
      return invalid();
    });
    if (!info?.isFile()) continue;
    const target = await realpath(path);
    files.push({ path: target, sha256: await fileHash(target) });
  }
  return { integrity: await fileHash(command), files };
}
