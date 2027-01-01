/**
 * Tasks of Windows, through the object of its scheduler. The commands that PowerShell has for them
 * ask WMI, and WMI answers no user of an SSH session who is not an administrator (R5578).
 */
export const SCHEDULE = `function Scheduler { $service=New-Object -ComObject Schedule.Service; $service.Connect(); $service }
# One that runs PowerShell with these words, as long as it takes, on a battery too.
function New-Task($service,[string]$line){
  $task=$service.NewTask(0)
  $task.Settings.DisallowStartIfOnBatteries=$false
  $task.Settings.StopIfGoingOnBatteries=$false
  $task.Settings.ExecutionTimeLimit='PT0S'
  $what=$task.Actions.Create(0)
  $what.Path='powershell.exe'
  $what.Arguments=$line
  $task
}
function Is-Missing($failure){
  $at=$failure.Exception
  while($at.InnerException){ $at=$at.InnerException }
  ($at.HResult -band 0xffff) -in 2,3
}
function Who-Am-I { [Security.Principal.WindowsIdentity]::GetCurrent().Name }
function Tasks-Of-Koda($service){ try{ $service.GetFolder('\\Koda') }catch{ if(-not (Is-Missing $_)){ throw } } }
# The folder of Koda goes with its last task. It stays while it holds one of another user.
function Drop-Tasks($service,[string]$like){
  $koda=Tasks-Of-Koda $service
  foreach($folder in @($koda,$service.GetFolder('\\'))){
    if(-not $folder){ continue }
    $names=@($folder.GetTasks(1) | ForEach-Object { $_.Name } | Where-Object { $_ -like $like })
    foreach($one in $names){ try{ $folder.DeleteTask($one,0) }catch{} }
  }
  if($koda -and $koda.GetTasks(1).Count -eq 0){ try{ $service.GetFolder('\\').DeleteFolder('Koda',0) }catch{} }
}
`;

/**
 * The one-shot tasks that start a command of this desktop (tier 2, L24b §5.30). Their script deletes
 * each at once. When the connection is lost in that moment, the next one deletes it (R5443).
 */
export const oneShot = (job: string): string => `koda-${job}`;
export const dropOneShots = (namespace: string): string =>
  `try{ Drop-Tasks (Scheduler) '${oneShot(namespace)}-*' }catch{}`;

/** `RegisterTaskDefinition`: how a task gets its user, without a password in either case. */
export const LOGON = { withoutSession: 2, inSession: 3 } as const;
