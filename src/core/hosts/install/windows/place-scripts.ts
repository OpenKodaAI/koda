import { psq } from '../../windows/shell';
import type { PlacedFiles } from '../place-scripts';
import type { RuntimePin } from '../ports';
import { PROBE } from '../probe-node';
import { oldOf } from './shell';

/** How the archive of a release becomes a folder on a Windows host. See `../place-scripts.ts`. */

const names = (files: PlacedFiles) => `
$parent=Join-Path $root ${psq(files.parent)}
$to=Join-Path $parent ${psq(files.name)}
$dir=Join-Path $parent ${psq(files.temporary)}
$part="$dir.part"
$sha256=${psq(files.pin.sha256)}
`;

/** The rests of our own last try go at once, those of another desktop after a day. */
const tidy = ({ namespace }: PlacedFiles) => `
foreach($item in Get-ChildItem -LiteralPath $parent -Force){
  if($item.Name -notmatch '^(?:tmp|old)-([0-9A-Za-z]{10})-'){ continue }
  if($Matches[1] -ceq ${psq(namespace.slice(0, 10))} -or $item.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddDays(-1)){
    try{ Clear-Tree $item.FullName }catch{}
  }
}
`;

export const inspect = (files: PlacedFiles) => `${names(files)}
Folder $parent
$all=Join-Path $root 'n'
$own=Join-Path $all ${psq(files.namespace)}
Folder $all; Folder $own; Secure $own
${tidy(files)}
if(Complete $to $sha256){
  try{ [IO.File]::SetLastWriteTimeUtc((Join-Path $to '.complete'),[DateTime]::UtcNow) }catch{}
  Say ('ok ready '+(Wire $root))
}else{ Say ('ok absent '+(Wire $root)) }
`;

/**
 * Each hop has to be HTTPS, and no more bytes than the file has are written. The proxy is the one
 * that this user has set in Windows.
 */
export const download = (files: PlacedFiles, url: string) => `${names(files)}
$done=$false
try{
  $tls=[Net.ServicePointManager]::SecurityProtocol
  if([int]$tls -ne 0){ [Net.ServicePointManager]::SecurityProtocol=$tls -bor 3072 }
  $at=[Uri]${psq(url)}
  $answer=$null
  for($hop=0;$hop -lt 10;$hop++){
    if($at.Scheme -ne 'https'){ Die 'download' }
    $ask=[Net.WebRequest]::Create($at)
    $ask.AllowAutoRedirect=$false
    $ask.Timeout=20000
    $ask.ReadWriteTimeout=60000
    $answer=$ask.GetResponse()
    if([int]$answer.StatusCode -lt 300){ break }
    $next=$answer.Headers['Location']
    $answer.Close()
    $answer=$null
    if(-not $next){ break }
    $at=New-Object Uri $at,$next
  }
  if(-not $answer){ Die 'download' }
  $from=$answer.GetResponseStream()
  $file=New-Object IO.FileStream $part,'Create','Write'
  try{
    $buffer=New-Object byte[] 131072
    $all=0
    while(($got=$from.Read($buffer,0,$buffer.Length)) -gt 0){
      $all+=$got
      if($all -gt ${files.pin.size}){ Die 'download' }
      $file.Write($buffer,0,$got)
    }
  }finally{ $file.Dispose(); $answer.Close() }
  $done=$true
}catch{
  try{ Clear-Tree $part }catch{}
  $why=Why $_
  if($why -ne 'disk_full'){ $why='download' }
  Say "fail $why"
}
if($done){ Say 'ok' }
`;

export const verify = (files: PlacedFiles) => `${names(files)}
if(-not (Plain-File $part)){ Die 'missing' }
if((Get-Item -LiteralPath $part -Force).Length -ne ${files.pin.size} -or (Hash $part) -cne $sha256){ Clear-Tree $part; Die 'mismatch' }
Say 'ok'
`;

const DEVICE = '^(?:con|prn|aux|nul|(?:com|lpt)\\d)(?:\\.|$)';

/** Runs a program without input. Gives what it said, and ends with `not_runnable` when it cannot. */
const TRY = `function Try-Run([string]$file,[string]$words){
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=$file
  $start.Arguments=$words
  $start.UseShellExecute=$false
  $start.RedirectStandardInput=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  try{ $test=[Diagnostics.Process]::Start($start) }catch{ Die 'not_runnable' }
  $test.StandardInput.Close()
  $said=$test.StandardOutput.ReadToEndAsync()
  $null=$test.StandardError.ReadToEndAsync()
  if(-not $test.WaitForExit(120000)){ try{ $test.Kill() }catch{}; Die 'not_runnable' }
  if($test.ExitCode -ne 0){ Die 'not_runnable' }
  if($said.Wait(10000)){ $said.Result.Trim() }
}
`;

/**
 * The files of an archive, and nothing that leads elsewhere: each name is checked before it becomes
 * a path. `top` finds the folder that all of them are in, or nothing. `check` then looks at them.
 */
const unpacking = (files: PlacedFiles, top: string, check: string) => `${names(files)}${TRY}
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem
$null=[IO.Directory]::CreateDirectory($dir)
try{
  $zip=[IO.Compression.ZipFile]::OpenRead($part)
  try{
    $top=''
    ${top}
    $made=@{}
    foreach($entry in $zip.Entries){
      $inner=$entry.FullName.Substring($top.Length)
      if($vendor -and ($inner -eq '' -or $inner.EndsWith('/'))){ continue }
      $path=$dir
      foreach($name in $inner.Split('/')){
        if($name -eq '' -or $name -match '[<>:"|?*\\\\\\x00-\\x1f]|[. ]$' -or $name -match '${DEVICE}'){ Die 'link' }
        $path=[IO.Path]::Combine($path,$name)
      }
      $folder=[IO.Path]::GetDirectoryName($path)
      if(-not $made.ContainsKey($folder)){ $null=[IO.Directory]::CreateDirectory($folder); $made[$folder]=1 }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$path,$false)
    }
  }finally{ $zip.Dispose() }
  ${check}
  Clear-Tree $part
}catch{
  $why=Why $_
  try{ Clear-Tree $part }catch{}
  try{ Again { Clear-Tree $dir } }catch{}
  Die $why
}
Say 'ok'
`;

/** The Node of the bundle loads what was compiled for this system. */
export const unpackCore = (files: PlacedFiles) =>
  unpacking(
    files,
    '$vendor=$false',
    `$node=Join-Path (Join-Path $dir 'bin') 'node.exe'
  $main=Join-Path (Join-Path $dir 'app') 'core-cli.js'
  if(-not (Plain-File $node) -or -not (Plain-File $main)){ Die 'incomplete' }
  $null=Try-Run $node ('-e "'+${psq(PROBE)}+'" "'+$main+'"')`,
  );

/**
 * Node has one folder on top and uv has none. An archive of these has no links for Windows: npm
 * comes with batch files, and Koda calls none of them. The program has to say its version.
 */
export const unpackRuntime = (kind: RuntimePin['kind'], version: string) => (files: PlacedFiles) =>
  unpacking(
    files,
    `$vendor=$true
    $first=@($zip.Entries)[0].FullName.Split('/')[0]+'/'
    $top=$first
    foreach($entry in $zip.Entries){ if(-not $entry.FullName.StartsWith($first,[StringComparison]::Ordinal)){ $top=''; break } }`,
    `$program=Join-Path $dir ${psq(`${kind}.exe`)}
  if(-not (Plain-File $program)){ Die 'incomplete' }
  ${kind === 'node' ? `if(-not (Plain-File (Join-Path $dir 'node_modules\\npm\\bin\\npm-cli.js'))){ Die 'incomplete' }` : ''}
  $said=Try-Run $program '--version'
  if($said -cnotmatch ${psq(kind === 'node' ? `^v${dots(version)}$` : `^uv ${dots(version)}(?: |$)`)}){ Die 'not_runnable' }`,
  );
const dots = (version: string) => version.replaceAll('.', '\\.');

/** Gives the folder its name. When another desktop was first, its folder is used. */
export const place = (files: PlacedFiles) => `${names(files)}
if(-not (Plain-Folder $dir)){ Die 'missing' }
[IO.File]::WriteAllText((Join-Path $dir '.complete'),"$sha256\`n")
if(-not (Complete $to $sha256)){
  if(Find $to){ Again { [IO.Directory]::Move($to,(Join-Path $parent ${psq(oldOf(files))})) } }
  try{ Again { if(Complete $to $sha256){ return }; [IO.Directory]::Move($dir,$to) } }
  catch{ if(-not (Complete $to $sha256)){ throw } }
}
if(-not (Complete $to $sha256)){ Die 'incomplete' }
${tidy(files)}
Say 'ok'
`;
