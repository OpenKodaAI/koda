import { END_TREE, MEMORY, OWNER, STARTED } from '../windows/shell';
import { AGENT_CLIS, FORGE_CLIS, PROBE_MARK } from './posix-script';

/**
 * What a Windows host has (L24b §5.8, §5.30), in the words of the other probe. It runs in Windows
 * PowerShell 5.1 and in 7. `Get-Command` finds the programs, and each version has five seconds. A
 * person who is logged in has the program of their desktop outside session 0, which has no screen.
 */

const list = (names: readonly string[]) => names.map((name) => `'${name}'`).join(',');

export const WINDOWS_PROBE = `$ErrorActionPreference='SilentlyContinue'
function Say($name,$value){ [Console]::Out.WriteLine('${PROBE_MARK} ' + $name + ' ' + ("$value" -split '[\\r\\n]')[0]) }
Say 'mode' $ExecutionContext.SessionState.LanguageMode
Say 'os' ('Windows ' + [Environment]::OSVersion.Version)
$arch=$env:PROCESSOR_ARCHITEW6432
if(-not $arch){$arch=$env:PROCESSOR_ARCHITECTURE}
Say 'arch' $arch
Say 'home' $env:USERPROFILE
Say 'config' $env:APPDATA
Say 'data' $env:LOCALAPPDATA
Say 'shell' ('powershell ' + $PSVersionTable.PSVersion)
${STARTED}${END_TREE}function Where-Program($name){ (Get-Command $name -CommandType Application | Select-Object -First 1).Source }
function Get-Version($file){
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=$env:ComSpec
  $start.Arguments='/d /s /c ""' + $file + '" --version"'
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.RedirectStandardInput=$true
  $start.UseShellExecute=$false
  $start.CreateNoWindow=$true
  $process=[Diagnostics.Process]::Start($start)
  if(-not $process){return ''}
  $process.StandardInput.Close()
  $text=$process.StandardOutput.ReadToEndAsync()
  $null=$process.StandardError.ReadToEndAsync()
  if(-not $process.WaitForExit(5000)){ End-Tree $process.Id; return '' }
  if(-not $text.Wait(1000)){return ''}
  if($text.Result -match '[0-9][0-9A-Za-z.+-]*'){return $Matches[0]}
  return ''
}
foreach($name in 'git','node','uv'){ $file=Where-Program $name; if($file){ Say $name (Get-Version $file) } }
foreach($name in 'rg','docker'){ if(Where-Program $name){ Say 'tool' $name } }
foreach($name in ${list(AGENT_CLIS)}){ $file=Where-Program $name; if($file){ Say 'agent' ($name + ' ' + (Get-Version $file) + ' ' + $file) } }
foreach($name in ${list(FORGE_CLIS)}){ $file=Where-Program $name; if($file){ Say 'forge' ($name + ' ' + (Get-Version $file)) } }
Say 'cpus' ([Environment]::ProcessorCount)
${MEMORY}if($room){ Say 'memBytes' $room[0] }
if(Get-Command Register-ScheduledTask){ Say 'detach' 'scheduled-task' } else { Say 'detach' 'none' }
${OWNER}$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach($shell in Get-Process explorer){
  if($shell.SessionId -gt 0 -and (Owner-Of $shell) -eq $me){ Say 'display' 'win-interactive'; break }
}
Say 'done' '1'
`;
