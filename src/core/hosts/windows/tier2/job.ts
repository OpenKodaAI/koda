import { POWERSHELL_START, windowsLine } from '../../script';
import { LOGON, oneShot, SCHEDULE } from '../scheduler';
import { COMMON, psq } from '../shell';
import { PREPARE, REQUEST } from './common';

/**
 * A command that outlives its connection, without a program of Koda (L24b §5.30, tier 2). A second
 * PowerShell starts outside the job of the connection: the server lets a process leave that job, and
 * where it does not, a one-shot scheduled task of this user or WMI starts it. Its command line holds
 * the name of a pipe and nothing else. The script and the variables go once over that pipe, which
 * only this user may open and which takes one connection.
 */

/** The process of the task. It keeps the files of the command and writes how it ended. */
const JOB = `${COMMON}${REQUEST}${PREPARE}
$r=ConvertFrom-Json (Read-Text $kodaIn)
$at=Join-Path (Native $r.dir) $r.id
function Tell([string]$words){ try{ Put $kodaIn ($words+"\`n") }catch{} }
function New-Out([string]$ending){ New-Object IO.FileStream "$at.$ending",'CreateNew','Write','ReadWrite,Delete' }
function Put-File([string]$path,[string]$words){ [IO.File]::WriteAllText("$path.tmp",$words); [IO.File]::Move("$path.tmp",$path) }
try{
  if([IO.File]::Exists("$at.pid")){ throw 'koda-exists' }
  $start=Prepare $r
  $start.RedirectStandardInput=$true
  $start.RedirectStandardOutput=$true
  $start.RedirectStandardError=$true
  $start.CreateNoWindow=$true
  $files=@((New-Out 'out'),(New-Out 'err'))
  $child=[Diagnostics.Process]::Start($start)
}catch{ Tell (Word $_); exit 1 }
$who="$($child.Id) $(Micros $child.StartTime)"
Put-File "$at.pid" "$who\`n"
Tell $who
$kodaIn.Dispose()
$feed=$child.StandardInput.BaseStream
$feeding=$null
if([IO.File]::Exists("$at.in")){ $given=[IO.File]::OpenRead("$at.in"); $feeding=$given.CopyToAsync($feed) }
else{ $feed.Close() }
$from=@($child.StandardOutput.BaseStream,$child.StandardError.BaseStream)
$parts=@((New-Object byte[] 32768),(New-Object byte[] 32768))
$kept=@(0,0)
$full=$false
$tasks=@($from[0].ReadAsync($parts[0],0,32768),$from[1].ReadAsync($parts[1],0,32768))
$gone=$null
while($tasks[0] -or $tasks[1]){
  if($feeding -and $feeding.IsCompleted){ $feeding=$null; try{ $feed.Close() }catch{} }
  $null=[Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($tasks | Where-Object { $_ }),200)
  for($i=0;$i -lt 2;$i++){
    $task=$tasks[$i]
    if(-not $task -or -not $task.IsCompleted){ continue }
    $got=0
    if(-not $task.IsFaulted){ $got=$task.Result }
    if($got -eq 0){ $tasks[$i]=$null; continue }
    # What passes the limit is read and dropped, so the program never waits for its reader.
    $now=[Math]::Min($got,8388608-$kept[$i])
    if($now -gt 0 -and -not $full){
      try{ $files[$i].Write($parts[$i],0,$now); $files[$i].Flush(); $kept[$i]+=$now }catch{ $full=$true }
    }
    $tasks[$i]=$from[$i].ReadAsync($parts[$i],0,32768)
  }
  # What it left behind may hold the outputs for good.
  if($child.HasExited){ if(-not $gone){ $gone=[Diagnostics.Stopwatch]::StartNew() }elseif($gone.ElapsedMilliseconds -ge 1000){ break } }
}
$child.WaitForExit()
foreach($file in $files){ $file.Dispose() }
$code=$child.ExitCode
if($code -lt 0){ $code=[long]$code+4294967296 }
if([IO.File]::Exists("$at.killed")){ $code=137 }
$words="$code"
if($full){ $words+=' full' }
Put-File "$at.status" "$words\`n"
`;

/** What the second PowerShell runs. `NAME` is the only thing that differs from one to another. */
const TASK = `${POWERSHELL_START}$ErrorActionPreference='Stop'
$kodaIn=New-Object IO.Pipes.NamedPipeClientStream '.','NAME','InOut'
$kodaIn.Connect(20000)
$owner=$kodaIn.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value
if($owner -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -and $owner -ne 'S-1-5-32-544'){exit 96}
$line=New-Object IO.MemoryStream
while(($byte=$kodaIn.ReadByte()) -ge 0 -and $byte -ne 10){$line.WriteByte($byte)}
$parts=[Text.Encoding]::ASCII.GetString($line.ToArray()).Split(':')
$bytes=[Convert]::FromBase64String($parts[1])
$hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-','')
if($hash -ne $parts[2]){exit 97}
& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($bytes)))
`;

/**
 * The functions that start the process. A test replaces them where Windows is missing. PowerShell has
 * no word for `CREATE_BREAKAWAY_FROM_JOB`, so `CreateProcessW` is called itself. The two blocks of
 * bytes are `STARTUPINFOW` and `PROCESS_INFORMATION` of a 64-bit Windows.
 *
 * `Is-Gone` says when a way has failed for good, so that nobody waits for a process that never
 * comes: a user without the right to log on as a batch job gets a task, and the task does not run.
 */
export const LEAVE = `${SCHEDULE}function Open-Door([string]$name){
  $rules=New-Object IO.Pipes.PipeSecurity
  $me=New-Object Security.Principal.SecurityIdentifier (Own-Sid)
  $rules.SetAccessRuleProtection($true,$false)
  $rules.SetOwner($me)
  $rules.AddAccessRule((New-Object IO.Pipes.PipeAccessRule $me,'FullControl','Allow'))
  New-Object IO.Pipes.NamedPipeServerStream $name,'InOut',1,'Byte','Asynchronous',0,0,$rules
}
function Is-Gone([int]$id,[string]$name){
  if($id){ return -not (Started $id) }
  # Not yet run, running or in the queue: every other result is the end of the task.
  $script:tasks.GetTask($name).LastTaskResult -notin 267011,267009,267045
}
function By-Leaving([string]$name,[string]$line){
  $takes=[type[]]@([IntPtr],[Text.StringBuilder],[IntPtr],[IntPtr],[bool],[uint32],[IntPtr],[IntPtr],[byte[]],[byte[]])
  $start=Native-Call 'kernel32.dll' 'CreateProcessW' ([bool]) $takes
  $info=New-Object byte[] 104
  $info[0]=104
  $made=New-Object byte[] 24
  $words=New-Object Text.StringBuilder ('"'+[Diagnostics.Process]::GetCurrentProcess().MainModule.FileName+'" '+$line)
  # CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW and CREATE_NEW_PROCESS_GROUP.
  if(-not $start::CreateProcessW([IntPtr]::Zero,$words,[IntPtr]::Zero,[IntPtr]::Zero,$false,[uint32]0x09000200,[IntPtr]::Zero,[IntPtr]::Zero,$info,$made)){
    throw (New-Object ComponentModel.Win32Exception ([Runtime.InteropServices.Marshal]::GetLastWin32Error()))
  }
  # Two handles come first. They go with this PowerShell, which ends soon.
  [BitConverter]::ToInt32($made,16)
}
function By-Task([string]$name,[string]$line){
  $service=Scheduler
  $made=$null
  for($try=1;-not $made;$try++){
    try{
      # Another command can take the folder away at this moment. Without it the task goes beside it.
      $script:tasks=if($try -lt 4){ Tasks-Of-Koda $service }else{ $service.GetFolder('\\') }
      if(-not $script:tasks){ $script:tasks=$service.GetFolder('\\').CreateFolder('Koda') }
      $made=$script:tasks.RegisterTaskDefinition($name,(New-Task $service $line),2,(Who-Am-I),$null,${LOGON.withoutSession})
    }catch{ if($try -ge 4){ throw } }
  }
  $null=$made.Run($null)
  0
}
function End-Task([string]$name){ try{ Drop-Tasks (Scheduler) $name }catch{} }
function By-Wmi([string]$name,[string]$line){
  $made=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine="powershell.exe $line"}
  if($made.ReturnValue -ne 0){ throw "koda-wmi_$($made.ReturnValue)" }
  $made.ProcessId
}
`;

const START = `$r=ConvertFrom-Json (Read-Text $kodaIn)
$own=@{}
foreach($name in $r.keep){ $value=[Environment]::GetEnvironmentVariable($name); if($value){ $own[$name]=$value } }
foreach($one in $r.env){ $cut=$one.IndexOf('=',1); if($cut -gt 0){ $own[$one.Substring(0,$cut)]=$one.Substring($cut+1) } }
$sent=Json @{dir=$r.dir;id=$r.id;argv=[string[]]@($r.argv);cwd=$r.cwd;keep=[string[]]@();env=[string[]]@($own.Keys | ForEach-Object { $_+'='+$own[$_] })}
$name=${psq(oneShot(''))}+$r.job
$action=${psq(TASK)}.Replace('NAME',$name)
$line='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($action))
try{ $door=Open-Door $name }catch{ Refuse 'exists' }
$coming=$door.WaitForConnectionAsync()
$via=''
$tried=@()
# The desktop waits for thirty seconds.
$waited=[Diagnostics.Stopwatch]::StartNew()
foreach($way in 'breakaway','scheduled-task','wmi'){
  try{
    $id=switch($way){ 'breakaway'{ By-Leaving $name $line } 'scheduled-task'{ By-Task $name $line } 'wmi'{ By-Wmi $name $line } }
    while(-not $coming.Wait(200)){
      if(Is-Gone $id $name){ throw 'koda-gone' }
      if($waited.ElapsedMilliseconds -ge 22000){ throw 'koda-late' }
    }
    $via=$way
  }catch{ $tried+=$way+' '+(Word $_) }
  if($way -eq 'scheduled-task'){ End-Task $name }
  if($via){ break }
}
if(-not $via){
  $door.Dispose()
  if(-not $r.mark){ Answer @{error='not_detachable';code=0;tried=[string[]]$tried}; exit 1 }
  Refuse 'not_detachable'
}
Put $door ${psq(windowsLine(JOB))}
Put $door ($sent+"\`n")
$said=Read-Text $door
$door.Dispose()
if($said -notmatch '^\\d+ \\d+$'){ if($said -notmatch '^\\w+$'){ $said='not_detachable' }; Refuse $said }
if(-not $r.follow){
  $parts=$said.Split(' ')
  Answer @{pid=[long]$parts[0];created=[long]$parts[1];via=$via}
  exit 0
}
`;

/**
 * The files of a command from where the desktop stopped, until it has ended. The first line names
 * it and the last one says how it ended: `lost` when nobody wrote that and its program is gone.
 */
const FOLLOW = `$at=Join-Path (Native $r.dir) $r.id
function Open-Out([string]$ending,$from){
  $file=New-Object IO.FileStream "$at.$ending",'Open','Read','ReadWrite,Delete'
  if($from){ $null=$file.Seek([long]$from,'Begin') }
  $file
}
$who=Words "$at.pid"
if(-not $who){ Refuse 'lost' }
try{ $files=@((Open-Out 'out' $r.out),(Open-Out 'err' $r.err)) }catch{ Refuse (Word $_) }
Put $Out "$($r.mark)\`n"
Put $Err "$($r.mark) $who\`n"
$to=@($Out,$Err)
$buffer=New-Object byte[] 32768
$rest=New-Object byte[] 256
$leaving=$kodaIn.ReadAsync($rest,0,256)
$gone=$null
$end=''
for($last=$false;;){
  $any=$false
  for($i=0;$i -lt 2;$i++){
    while(($got=$files[$i].Read($buffer,0,$buffer.Length)) -gt 0){ $any=$true; $to[$i].Write($buffer,0,$got); $to[$i].Flush() }
  }
  if($last){ break }
  # The status comes after the last output, so one more look after it finds everything.
  $end=Words "$at.status"
  $last=[bool]$end
  if(-not $last -and (Started $who.Split(' ')[0]) -ne $who.Split(' ')[1]){
    if(-not $gone){ $gone=[Diagnostics.Stopwatch]::StartNew() }
    elseif($gone.ElapsedMilliseconds -ge 5000){ $end='lost'; $last=$true }
  }
  if($leaving.IsCompleted){
    if($leaving.IsFaulted -or $leaving.Result -eq 0){ exit 0 }
    $leaving=$kodaIn.ReadAsync($rest,0,256)
  }
  if(-not $any -and -not $last){ Start-Sleep -Milliseconds 100 }
}
Put $Err "$($r.mark) end $end\`n"
exit 0
`;

export const DETACH = LEAVE + START + FOLLOW;
export const FOLLOW_ONLY = `$r=ConvertFrom-Json (Read-Text $kodaIn)
${FOLLOW}`;

/**
 * The tree of a process that is still the one that was recorded. When it ended in the time that it
 * had, its number can be another's: then nothing ends, and its files say how it ended (R5441).
 */
export const KILL = `$r=ConvertFrom-Json (Read-Text $kodaIn)
$killed=$false
if($r.pid -gt 4 -and (Started $r.pid) -eq "$($r.created)"){
  if($r.grace -gt 0){
    & { $ErrorActionPreference='Continue'; try{ & taskkill.exe /T /PID $r.pid 2>&1 | Out-Null }catch{} }
    $asked=[Diagnostics.Stopwatch]::StartNew()
    while($asked.ElapsedMilliseconds -lt $r.grace -and (Started $r.pid) -eq "$($r.created)"){ Start-Sleep -Milliseconds 100 }
  }
  if((Started $r.pid) -eq "$($r.created)"){
    if($r.dir -and $r.id){ try{ [IO.File]::WriteAllText((Join-Path (Native $r.dir) ($r.id+'.killed')),'') }catch{} }
    End-Tree $r.pid "$($r.created)"
    $asked=[Diagnostics.Stopwatch]::StartNew()
    while(($left=(Started $r.pid) -eq "$($r.created)") -and $asked.ElapsedMilliseconds -lt 5000){ Start-Sleep -Milliseconds 100 }
    $killed=-not $left
  }
}
Answer @{killed=$killed}
`;
