import { win32 } from 'node:path';
import { KodaError } from '../../kernel';
import type { HostFiles, HostLink, HostNative, HostPrivateFile, HostPrograms } from '../ports';
import { FileNameSchema } from '../posix/programs';
import { PROGRAMS } from './open-script';
import { placeOf } from './places';
import { COMMON, FOLDERS, psList, psq } from './shell';

/**
 * The private folder of an agent CLI on a Windows host (L24b §5.31 items 2 to 4), and what finds the
 * CLIs there. Everything below `%USERPROFILE%\\.koda` has the DACL of that folder from the moment
 * that it is made, so its files can come over SFTP (R5080).
 */

const SCRIPT_MS = 60_000;

export type AskWords = (
  make: (mark: string) => string,
  use: { timeoutMs: number; class?: 'control'; signal?: AbortSignal },
) => Promise<string[]>;

export const say = (mark: string) =>
  `${COMMON}${FOLDERS}function Say([string]$words){ Put $Out (${psq(mark + ' ')}+$words+"\`n") }\n`;

const makeFolder = (mark: string, path: string) => `${say(mark)}
$path=Native ${psq(placeOf(path))}
Folder (Split-Path -Parent $path)
if(Test-Path -LiteralPath $path){ exit 0 }
$null=[IO.Directory]::CreateDirectory($path)
Say 'ok'
`;

const eraseFolder = (mark: string, path: string) => `${say(mark)}
$path=Native ${psq(placeOf(path))}
Again { Erase-Folder $path }
Say 'ok'
`;

const sweepLogins = (mark: string, folder: string, keep: readonly string[]) => `${say(mark)}
$folder=Native ${psq(placeOf(folder))}
$keep=${psList(keep)}
if(Test-Path -LiteralPath $folder){
  foreach($one in Get-ChildItem -LiteralPath $folder -Force -Directory -Filter 'crd_*'){
    if($keep -cnotcontains $one.Name){ Remove-Tree $one.FullName }
  }
}
Say 'ok'
`;

/**
 * A relative folder of the search path means something else in each program, and a share would get
 * the login of the user. The stubs of the Store start the Store.
 */
const findFile = (
  mark: string,
  names: readonly string[],
  folders: readonly string[],
) => `${say(mark)}
$all=@($env:PATH,[Environment]::GetEnvironmentVariable('Path','User')) | Where-Object { $_ } | ForEach-Object { $_.Split([IO.Path]::PathSeparator) }
$all=@($all)+${psList(folders)}
foreach($name in ${psList(names)}){
  foreach($folder in $all){
    $folder=Wire ([Environment]::ExpandEnvironmentVariables($folder).Trim().Trim('"'))
    if($folder -notmatch '^[A-Za-z]:[\\\\/]' -or $folder -match '\\\\WindowsApps\\\\?$'){ continue }
    $file=$folder.TrimEnd([char[]]'\\/')+'\\'+$name
    if(Test-Path -LiteralPath (Native $file) -PathType Leaf){ Say "found $file"; exit 0 }
  }
}
Say 'none'
`;

export function createWindowsPrograms(deps: {
  link: Pick<HostLink, 'listen'>;
  words: AskWords;
  files: Pick<HostFiles, 'create'>;
  run: string;
  idOf(id: string): string;
}): HostPrograms & {
  fill(id: string, files: readonly HostPrivateFile[]): Promise<void>;
  folders: Pick<HostNative, 'find' | 'folder' | 'erase' | 'sweep'>;
} {
  const { link, words, files, run } = deps;
  const at = (id: string) => win32.join(run, PROGRAMS, deps.idOf(id));
  async function sure(make: (mark: string) => string, use: { class?: 'control' } = {}) {
    const answer = await words(make, { timeoutMs: SCRIPT_MS, ...use });
    if (!answer.includes('ok'))
      throw new KodaError('host.unreachable', { detail: 'a folder of Koda' });
  }

  return {
    async open(id) {
      const folder = at(id);
      await sure((mark) => makeFolder(mark, folder));
      return { folder, socketPath: null };
    },
    async fill(id, list) {
      for (const { name, body } of list) {
        const path = win32.join(at(id), FileNameSchema.parse(name));
        await files.create(path, Buffer.from(body), 0o600);
      }
    },
    listen: (id, way, accept) =>
      way === 'port'
        ? link.listen({ port: 0 }, accept)
        : Promise.reject(new KodaError('host.forwarding_denied', { detail: deps.idOf(id) })),
    close: (id) => sure((mark) => eraseFolder(mark, at(id)), { class: 'control' }),
    folders: {
      async find(names, places) {
        const use = { timeoutMs: SCRIPT_MS };
        const [answer] = await words((mark) => findFile(mark, names, places), use);
        if (answer === undefined) throw new KodaError('host.unreachable', { detail: 'a search' });
        return answer === 'none' ? null : placeOf(answer.replace(/^found /, ''));
      },
      folder: (path) => sure((mark) => makeFolder(mark, path)),
      erase: (path) => sure((mark) => eraseFolder(mark, path)),
      sweep: (folder, keep) => sure((mark) => sweepLogins(mark, folder, keep)),
    },
  };
}
