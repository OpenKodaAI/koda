import { placeOf } from './places';
import { dropOneShots, SCHEDULE } from './scheduler';
import { COMMON, FOLDERS, psList, psq } from './shell';

/**
 * The first script of a connection that does work on a Windows host: the folders of this desktop
 * (L24b §2.6), what is too old in them, and what every later command needs to know.
 */

export const RUN_DAYS = 7;
const MAX_JOBS = 500;
/** The folder of the private folders of agent CLIs, in `run`. */
export const PROGRAMS = 'rts';

/** `<state> <pid> <created>` of one job. */
const LOOK = `function Look([string]$id){
  $at=Join-Path $run $id
  $who=Words "$at.pid"
  if(Words "$at.status"){ return "exited $who" }
  $parts=$who.Split(' ')
  if($parts.Length -eq 2 -and (Started $parts[0]) -eq $parts[1]){ return "alive $who" }
  "lost $who"
}
`;

export const openWindowsHost = (options: {
  mark: string;
  namespace: string;
  /** Commands that Koda still has an open row for. Their files stay, however old they are. */
  open: readonly string[];
  /** 0 keeps nothing (`tools.trashRetentionDays`). */
  trashDays: number;
}) => `${COMMON}${FOLDERS}${SCHEDULE}${LOOK}
function Say([string]$words){ Put $Out (${psq(options.mark + ' ')}+$words+"\`n") }
try{
  $at=Join-Path (Native $env:USERPROFILE) '.koda'
  if(-not (Test-Path -LiteralPath $at)){ Folder $at; Secure $at }
  $own=Join-Path (Join-Path $at 'n') ${psq(options.namespace)}
  $run=Join-Path $own 'run'
  $trash=Join-Path $own 'trash'
  Folder (Join-Path $at 'n'); Folder $own; Secure $own; Folder $run; Folder $trash
  $open=${psList(options.open)}
  $old=[DateTime]::UtcNow.AddDays(-${RUN_DAYS})
  foreach($item in Get-ChildItem -LiteralPath $run -Force){
    # What a Core keeps there says where it is, however long it runs.
    if($item.Name -match '^(?:prc_|idx-)' -and $item.LastWriteTimeUtc -lt $old -and $open -notcontains $item.Name.Split('.')[0]){ try{ Remove-Tree $item.FullName }catch{} }
  }
  # No program outlives its connection, so these are left over, with the key of a bridge in them.
  try{ Remove-Tree (Join-Path $run ${psq(PROGRAMS)}) }catch{}
  # Whoever started a command with one is gone too.
  ${dropOneShots(options.namespace)}
  $old=[DateTime]::UtcNow.AddDays(-${options.trashDays})
  foreach($group in Get-ChildItem -LiteralPath $trash -Force -Directory){
    foreach($item in Get-ChildItem -LiteralPath $group.FullName -Force){
      if($item.LastWriteTimeUtc -lt $old){ try{ Remove-Tree $item.FullName }catch{} }
    }
    if(-not [IO.Directory]::GetFileSystemEntries($group.FullName)){ try{ [IO.Directory]::Delete($group.FullName) }catch{} }
  }
  Say ('at '+(Wire $at))
  Say ('home '+$env:USERPROFILE)
  $arch=$env:PROCESSOR_ARCHITEW6432
  if(-not $arch){ $arch=$env:PROCESSOR_ARCHITECTURE }
  Say "arch $arch"
  foreach($file in (Get-ChildItem -LiteralPath $run -Force -Filter '*.pid' | Select-Object -First ${MAX_JOBS})){
    $id=$file.Name.Substring(0,$file.Name.Length-4)
    Say ("job $id "+(Look $id))
  }
  Say 'done'
}catch{ Say ('fail '+(Why $_)) }
`;

const inRun = (mark: string, run: string) => `${COMMON}
$run=Native ${psq(run)}
function Say([string]$words){ Put $Out (${psq(mark + ' ')}+$words+"\`n") }
`;

export const inspectWindowsJobs = (mark: string, run: string, ids: readonly string[]) =>
  `${inRun(mark, run)}${LOOK}
foreach($id in ${psList(ids)}){
  if(Test-Path -LiteralPath (Join-Path $run "$id.pid")){ Say ("job $id "+(Look $id)) }else{ Say "job $id lost" }
}
`;

export const discardWindowsJobs = (mark: string, run: string, ids: readonly string[]) =>
  `${inRun(mark, run)}${FOLDERS}
$stays=$false
foreach($id in ${psList(ids)}){
  foreach($file in Get-ChildItem -LiteralPath $run -Force -Filter "$id.*"){ try{ Remove-Tree $file.FullName }catch{ $stays=$true } }
}
if(-not $stays){ Say 'done' }
`;

/**
 * The folder of an agent and the one for the temporary files of a run (L09 §5.9). The second one is
 * in the folder for temporary files of the user, which nobody else enters.
 */
export const windowsRoom = (
  outputDir: string | null,
  tempDir: string | null,
) => `${COMMON}${FOLDERS}
try{
  ${outputDir === null ? '' : `$null=[IO.Directory]::CreateDirectory((Native ${psq(placeOf(outputDir))}))`}
  ${tempDir === null ? '' : `Folder (Native ${psq(placeOf(tempDir))})`}
}catch{ exit 1 }
exit 0
`;
