import { KodaError } from '../../kernel';
import { HELPER_FILES } from '../install/builds';
import { pinnedStream } from '../install/placement';
import type { HostBuilds, InstallHost } from '../install';
import { placeOf } from './places';
import { COMMON, FOLDERS, psq } from './shell';

/**
 * Brings `koda-winsup.exe`, `koda-hook.exe` (L24b §5.30, tier 1) and `koda-desk.exe` (L23 §5.11) to
 * a Windows host. The hash of each is checked there with each connection before it is used, and it
 * has to pass its own test: a policy of the host that refuses it shows here, and the host then works
 * without it.
 */

const MINUTE = 60_000;

export interface WindowsInstallHost extends Pick<InstallHost, 'namespace' | 'upload'> {
  /** Runs a script in PowerShell. */
  script: InstallHost['script'];
  /** `%USERPROFILE%\\.koda`. */
  root: string;
  newMark(): string;
  /** Its processor is one of ARM. */
  arm?: boolean;
}

const script = (
  mark: string,
  use: {
    folder: string;
    to: string;
    temporary: string;
    size: number;
    sha256: string;
    named: string;
  },
) => `${COMMON}${FOLDERS}
function Say([string]$words){ Put $Out (${psq(mark + ' ')}+$words+"\`n") }
function Right([string]$path){
  if(-not (Test-Path -LiteralPath $path -PathType Leaf)){ return $false }
  $item=Get-Item -LiteralPath $path -Force
  if((Is-Link $item) -or $item.Length -ne ${use.size}){ return $false }
  $file=[IO.File]::OpenRead($path)
  try{ $hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($file)) }finally{ $file.Dispose() }
  $hash.Replace('-','') -eq ${psq(use.sha256)}
}
function Test-Self([string]$path){
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=$path
  $start.Arguments='selftest'
  $start.UseShellExecute=$false
  $start.RedirectStandardInput=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  try{ $test=[Diagnostics.Process]::Start($start) }catch{ return $false }
  $test.StandardInput.Close()
  $words=$test.StandardOutput.ReadToEndAsync()
  $null=$test.StandardError.ReadToEndAsync()
  if(-not $test.WaitForExit(20000)){ try{ $test.Kill() }catch{}; return $false }
  $test.ExitCode -eq 0 -and $words.Wait(2000) -and $words.Result -match ${psq(`"helper":"${use.named}"`)}
}
try{
  $folder=Native ${psq(use.folder)}
  $to=Native ${psq(use.to)}
  $new=Native ${psq(use.temporary)}
  $bin=Split-Path -Parent $folder
  Folder $bin; Secure $bin; Folder $folder
  if(-not (Right $to)){
    if(-not (Test-Path -LiteralPath $new)){ Say 'absent'; exit 0 }
    if(-not (Right $new)){ Remove-Tree $new; Say 'fail mismatch'; exit 0 }
    if(Test-Path -LiteralPath $to){ Remove-Tree $to }
    [IO.File]::Move($new,$to)
  }
  if(Test-Path -LiteralPath $new){ Remove-Tree $new }
  if(Test-Self $to){ Say 'ready' }else{ Say 'unusable' }
}catch{ Say ('fail '+(Why $_)) }
`;

/** The full path of a helper. Undefined where it cannot run, or where this Koda has none. */
export async function ensureProgram(
  name: 'kodaWinsup' | 'kodaHook' | 'kodaDesk',
  host: WindowsInstallHost,
  builds: Pick<HostBuilds, 'manifest' | 'helper'>,
  signal: AbortSignal,
): Promise<string | undefined> {
  // Windows on ARM runs the programs of the other one, and takes its time for a picture.
  const own = name === 'kodaDesk' && host.arm ? builds.manifest.hostHelpers['win32-arm64'] : null;
  const target = own?.[name] ? 'win32-arm64' : 'win32-x64';
  const pin = builds.manifest.hostHelpers[target]?.[name];
  if (!pin) return undefined;
  const named = HELPER_FILES[name].replace(/\.exe$/, '');
  const folder = placeOf(`${host.root}\\bin\\${pin.sha256}`);
  const to = `${folder}\\${named}.exe`;
  const temporary = `${to}.tmp-${host.namespace}`;
  async function say(): Promise<string> {
    const mark = host.newMark();
    const text = script(mark, {
      folder,
      to,
      temporary,
      named,
      size: pin?.size ?? 0,
      sha256: pin?.sha256 ?? '',
    });
    const { stdout } = await host.script(text, { timeoutMs: MINUTE, signal });
    const line = stdout.split('\n').findLast((one) => one.startsWith(mark + ' '));
    return line?.slice(mark.length + 1).trim() ?? 'fail no_answer';
  }
  const failed = (reason: string) =>
    new KodaError('host.install_failed', { params: { step: 'place', reason } });

  let state = await say();
  // An upload that was cut leaves half a file, which is taken away.
  if (state === 'fail mismatch') state = await say();
  if (state === 'absent') {
    const body = await builds.helper(target, name);
    const pinned = pinnedStream(pin, () => undefined);
    body.once('error', (error) => pinned.destroy(error));
    pinned.once('close', () => body.destroy());
    await host.upload(temporary, body.pipe(pinned), { mode: 0o700, signal });
    state = await say();
  }
  if (state === 'ready') return to;
  if (state === 'unusable') return undefined;
  if (state === 'fail disk_full') throw new KodaError('host.disk_full');
  throw failed(state.replace(/^fail /, ''));
}
