import { dropOneShots, LOGON, SCHEDULE } from '../../windows/scheduler';
import { psq } from '../../windows/shell';
import { SIGN, taskArguments, taskOf, type BootPlan } from './plan';

/** Registers the scheduled task of a Windows host, and removes it (L24b §5.33.5). */

const PLACE = (namespace: string) => `
$own=Join-Path (Join-Path $root 'n') ${psq(namespace)}
$script=Join-Path $own 'boot.ps1'
function Ours([string]$path){
  if(-not (Find $path)){ return $true }
  (Plain-File $path) -and [IO.File]::ReadAllText($path).Contains(${psq(SIGN)})
}
`;

/** Koda has a folder of its own there. It goes with the last task. */
const SCHEDULER = `${SCHEDULE}function Add-Task([string]$name,[string]$line,[string]$who,[bool]$atStart){
  $service=Scheduler
  $task=New-Task $service $line
  # One that still runs is not started a second time.
  $task.Settings.MultipleInstances=2
  $task.Settings.RestartCount=5
  $task.Settings.RestartInterval='PT1M'
  if($atStart){ $null=$task.Triggers.Create(8); $logon=${LOGON.withoutSession} }
  else{ $when=$task.Triggers.Create(9); $when.UserId=$who; $logon=${LOGON.inSession} }
  $folder=Tasks-Of-Koda $service
  if(-not $folder){ $folder=$service.GetFolder('\\').CreateFolder('Koda') }
  $null=$folder.RegisterTaskDefinition($name,$task,6,$who,$null,$logon)
}
function Find-Task([string]$name){
  $folder=Tasks-Of-Koda (Scheduler)
  if($folder){ try{ $folder.GetTask($name) }catch{ if(-not (Is-Missing $_)){ throw } } }
}
function Starts-At-Boot($task){ foreach($when in $task.Definition.Triggers){ if($when.Type -eq 8){ return $true } }; $false }
function Drop-Task([string]$name){
  (Tasks-Of-Koda (Scheduler)).DeleteTask($name,0)
  Drop-Tasks (Scheduler) $name
}
`;

/** One that an administrator made to start with the host stays as it is. */
export function installWindows(namespace: string, { files }: BootPlan): string {
  const [script] = files;
  if (!script) throw new RangeError('boot plan');
  return `${PLACE(namespace)}${SCHEDULER}
if(-not (Plain-Folder $own)){ Die 'missing' }
if(-not (Ours $script)){ Die 'not_ours' }
[IO.File]::WriteAllText("$script.tmp",${psq(script.text)})
Put-In "$script.tmp" $script
$me=Who-Am-I
$name=${psq(taskOf(namespace))}
$known=Find-Task $name
if($known -and (Starts-At-Boot $known)){ Say "ok boot $me"; exit 0 }
foreach($early in $true,$false){
  try{ Add-Task $name ${psq(taskArguments(script.path))} $me $early }catch{ continue }
  Say ('ok '+$(if($early){'boot'}else{'login'})+" $me")
  exit 0
}
Die 'not_enabled'
`;
}

export const removeWindows = (namespace: string): string => `${PLACE(namespace)}${SCHEDULER}
$name=${psq(taskOf(namespace))}
if(Find-Task $name){ Drop-Task $name; if(Find-Task $name){ Die 'denied' } }
${dropOneShots(namespace)}
if((Find $script) -and (Plain-Folder $own)){ Clear-Tree $script }
Say 'ok'
`;
