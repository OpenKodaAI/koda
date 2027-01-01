import { END_TREE, psq } from '../../windows/shell';

/**
 * Start, stop and bookkeeping of one namespace on a Windows host (L24b §2.6, §5.13, §5.30). The
 * supervisor that starts the Core writes `run\\serve.pid` with the time that Windows knows for it. A
 * Core cannot ask Windows for its own, so that file and not `core.port` says whose the port is.
 */

/** The name of the files that the supervisor of the Core keeps in `run`. */
export const SERVE = 'serve';
/** The Core ends itself when this file appears. Windows has no signal that asks a program to end. */
export const STOP_FILE = 'core.stop';

const space = (namespace: string) => `
$all=Join-Path $root 'n'
$own=Join-Path $all ${psq(namespace)}
$run=Join-Path $own 'run'
$data=Join-Path $own 'data'
`;
/** The folders, closed to everybody else. What is made in them later takes that over. */
const folders = `
Folder $all; Folder $own; Secure $own; Folder $run; Folder $data; Secure $data
`;

const RUNNING = `
function Serving {
  $file=Join-Path $run '${SERVE}.pid'
  if(-not (Plain-Folder $run) -or -not (Plain-File $file)){ return 0 }
  if((Words $file) -notmatch '^(\\d{1,10}) (\\d{1,18})$'){ return 0 }
  $id=[long]$Matches[1]
  $script:began=$Matches[2]
  if($id -gt 4 -and $id -le 2147483647 -and (Started $id) -eq $began){ return $id }
  0
}
function Port-Of([long]$id){
  $file=Join-Path $run 'core.port'
  if($id -eq 0 -or -not (Plain-File $file)){ return 0 }
  if((Words $file) -match '^(\\d{1,5}) (\\d{1,10}) \\d+$' -and [long]$Matches[2] -eq $id){ return [int]$Matches[1] }
  0
}
${END_TREE}`;

/** The folder for the key, made before the first start. */
export const keyFolder = (namespace: string) => `${space(namespace)}${folders}
Say ('ok '+(Wire $data))
`;

/** The key takes its name in one step, and nobody but this user and the system may read it. */
export const key = (namespace: string, temporary: string) => `${space(namespace)}${folders}
$new=Join-Path $data ${psq(temporary)}
if(-not (Plain-File $new)){ Die 'missing' }
$null=& icacls.exe $new '/inheritance:r' '/grant:r' ('*'+(Own-Sid)+':F') '*S-1-5-18:F' '/Q'
if($LASTEXITCODE -ne 0){ Clear-Tree $new; Die 'denied' }
$to=Join-Path $data 'link.key'
if(Find $to){ Remove-Tree $to }
[IO.File]::Move($new,$to)
Say 'ok'
`;

/** Where Koda is on this host. */
export const root = `Say ('ok '+(Wire $root))`;

export interface Start {
  /** What reads the request: the helper, or a PowerShell with a script before it. */
  file: string;
  arguments: string;
  input: readonly string[];
}

/**
 * The supervisor answers when the process is there, and the Core writes its port when it listens.
 * One that ends before says why with its exit code, as on a POSIX host.
 */
export const start = (
  namespace: string,
  version: string,
  sha256: string | undefined,
  by: Start,
) => `${space(namespace)}${folders}${RUNNING}
if(-not (Complete (Join-Path (Join-Path $root 'core') ${psq(version)}) ${psq(sha256 ?? '')})){ Die 'incomplete' }
if((Serving) -ne 0){ Die 'running' }
foreach($item in Get-ChildItem -LiteralPath $run -Force){
  if($item.Name -match '^(?:core|${SERVE})\\.'){ $old=$item.FullName; Again { Remove-Tree $old } }
}
$start=New-Object Diagnostics.ProcessStartInfo
$start.FileName=${by.file === 'powershell.exe' ? psq(by.file) : `Native ${psq(by.file)}`}
$start.Arguments=${psq(by.arguments)}
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.RedirectStandardInput=$true
$start.RedirectStandardOutput=$true
$start.RedirectStandardError=$true
$given=$Text.GetBytes(${by.input.map(psq).join('+')})
$by=[Diagnostics.Process]::Start($start)
$said=$by.StandardOutput.ReadToEndAsync()
$null=$by.StandardError.ReadToEndAsync()
$by.StandardInput.BaseStream.Write($given,0,$given.Length)
$by.StandardInput.Close()
if(-not $by.WaitForExit(90000)){ try{ $by.Kill() }catch{} }
$status=Join-Path $run '${SERVE}.status'
$waited=[Diagnostics.Stopwatch]::StartNew()
if(-not ((Serving) -ne 0 -or (Find $status))){
  if($said.Wait(2000) -and $said.Result -match '"not_detachable"'){ Die 'not_detachable' }
  Die 'failed'
}
while($waited.ElapsedMilliseconds -lt 120000){
  if((Port-Of (Serving)) -ne 0){ Say 'ok'; exit 0 }
  $end=Words $status
  if($end){ if($end.Split(' ')[0] -eq '4'){ Die 'newer' }; Die 'failed' }
  Start-Sleep -Milliseconds 100
}
$left=Serving
if($left -ne 0){ End-Tree $left $began }
Die 'failed'
`;

/**
 * Whether Koda put a Core of this desktop here. It makes and changes nothing (L24b §5.23.1). A
 * folder that cannot be listed now is no answer: it is not taken for an empty one.
 */
export const isThere = (namespace: string) => `${space(namespace)}
function Listed([string]$path){
  try{ [void][IO.Directory]::GetFileSystemEntries($path); $true }
  catch [IO.DirectoryNotFoundException]{ $false }
  catch{ Die 'denied' }
}
if(-not (Listed (Native $env:USERPROFILE))){ Die 'home' }
foreach($one in @($root,$own)){ if(-not (Listed $one)){ Say 'ok absent'; exit 0 } }
if((Test-Path -LiteralPath (Join-Path $own 'core-version')) -or (Test-Path -LiteralPath (Join-Path $data 'link.key'))){ Say 'ok there' }else{ Say 'ok absent' }
`;

export const recorded = (namespace: string) => `${space(namespace)}
$file=Join-Path $own 'core-version'
if(Plain-File $file){ Say ('ok '+(Words $file)) }else{ Say 'ok' }
`;

/** A port whose process is gone may be anybody's by now. */
export const port = (namespace: string) => `${space(namespace)}${RUNNING}
$port=Port-Of (Serving)
if($port -ne 0){ Say "ok $port" }else{ Say 'ok' }
`;

export const stop = (namespace: string) => `${space(namespace)}${RUNNING}
$id=Serving
$since=$began
if($id -eq 0){ Say 'ok absent'; exit 0 }
try{ [IO.File]::WriteAllText((Join-Path $run '${STOP_FILE}'),'') }catch{}
$waited=[Diagnostics.Stopwatch]::StartNew()
while((Serving) -ne 0 -and $waited.ElapsedMilliseconds -lt 20000){ Start-Sleep -Milliseconds 200 }
if((Serving) -ne 0){
  End-Tree $id $since
  $waited=[Diagnostics.Stopwatch]::StartNew()
  while((Serving) -ne 0 -and $waited.ElapsedMilliseconds -lt 5000){ Start-Sleep -Milliseconds 200 }
}
try{ Clear-Tree (Join-Path $run '${STOP_FILE}') }catch{}
if((Serving) -ne 0){ Die 'failed' }
Say 'ok stopped'
`;

export const record = (namespace: string, version: string, temporary: string) => `
${space(namespace)}${folders}
$file=Join-Path $own 'core-version'
$old=''
if(Plain-File $file){
  $known=@((Words $file).Split(' '))
  if($known[0] -cne ${psq(version)}){ $old=$known[0] }elseif($known.Count -gt 1){ $old=$known[1] }
}
$new=Join-Path $own ${psq(temporary)}
[IO.File]::WriteAllText($new,(${psq(version)}+' '+$old).Trim()+"\`n")
Put-In $new $file
Say 'ok'
`;

/** The same rule as on a POSIX host: no namespace names it, and its mark is a day old or missing. */
export const prune = `
$core=Join-Path $root 'core'
$all=Join-Path $root 'n'
Folder $core; Folder $all
$used=@(foreach($one in Get-ChildItem -LiteralPath $all -Force){
  $file=Join-Path $one.FullName 'core-version'
  if(Plain-File $file){ (Words $file).Split(' ') }
})
$gone=''
foreach($item in Get-ChildItem -LiteralPath $core -Force){
  if($item.Name -notmatch '^\\d+\\.\\d+\\.\\d[0-9A-Za-z.-]*$' -or -not (Plain-Folder $item.FullName)){ continue }
  $mark=Find (Join-Path $item.FullName '.complete')
  if($mark -and $mark.LastWriteTimeUtc -gt [DateTime]::UtcNow.AddDays(-1)){ continue }
  if($used -ccontains $item.Name){ continue }
  try{ Clear-Tree $item.FullName; $gone+=' '+$item.Name }catch{}
}
Say "ok$gone"
`;

/**
 * As the versions of the Core. The folder gets another name first: Windows does not move one whose
 * program still runs, and then all of it stays.
 */
const PRUNE_RUNTIMES = `
$parent=Join-Path $root 'runtime'
Folder $all; Folder $parent
$used=@(foreach($one in Get-ChildItem -LiteralPath $all -Force){
  $file=Join-Path $one.FullName 'runtimes'
  if(Plain-File $file){ (Words $file).Split("\`n") | ForEach-Object { $_.Trim() } }
})
$gone=''
foreach($item in Get-ChildItem -LiteralPath $parent -Force){
  if($item.Name -cnotmatch '^(?:node|uv)-\\d[0-9A-Za-z.-]*$' -or -not (Plain-Folder $item.FullName)){ continue }
  $mark=Find (Join-Path $item.FullName '.complete')
  if($mark -and $mark.LastWriteTimeUtc -gt [DateTime]::UtcNow.AddDays(-1)){ continue }
  if($used -ccontains $item.Name){ continue }
  $old=Join-Path $parent ('old-0000000000-'+$item.Name)
  try{ Clear-Tree $old; [IO.Directory]::Move($item.FullName,$old); $gone+=' '+$item.Name; Clear-Tree $old }catch{}
}
Say "ok$gone"
`;
export const pruneRuntimes = `
$all=Join-Path $root 'n'
if(-not (Find (Join-Path $root 'runtime'))){ Say 'ok'; exit 0 }
${PRUNE_RUNTIMES}`;

/** This namespace uses these runtimes and no others (L24b §2.6, §5.34). */
export const claimRuntimes = (namespace: string, names: readonly string[], temporary: string) => `
${space(namespace)}Folder $all; Folder $own; Secure $own
$file=Join-Path $own 'runtimes'
$new=Join-Path $own ${psq(temporary)}
[IO.File]::WriteAllText($new,${psq(names.join(' '))}.Replace(' ',"\`n")+"\`n")
Put-In $new $file
${PRUNE_RUNTIMES}`;

/**
 * The folder of a namespace is its claim on what desktops share. That goes only with the last one,
 * and then as far as Windows lets go of it: a helper that still answers holds its own file.
 */
export const remove = (namespace: string) => `${space(namespace)}${RUNNING}
$there=Find $own
if($there -and (Is-Link $there)){ Die 'link' }
if((Serving) -ne 0){ Die 'running' }
try{ & schtasks.exe /Delete /TN ${psq('koda-desk-' + namespace)} /F 2>&1 | Out-Null }catch{}
Again { Clear-Tree $own }
if((Test-Path -LiteralPath $all) -and [IO.Directory]::GetFileSystemEntries($all)){ Say 'ok shared'; exit 0 }
foreach($name in 'core','bin','runtime','desk','n'){ try{ Clear-Tree (Join-Path $root $name) }catch{} }
try{ if(Plain-Folder $root){ [IO.Directory]::Delete($root,$false) } }catch{}
Say 'ok last'
`;
