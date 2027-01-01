/**
 * How a program ended, as Windows writes it. The shell of the user can turn the code of this script
 * into another one, so the code is said as well (R5579).
 */
const UNSIGNED =
  'function Unsigned([long]$code){ if($code -lt 0){ $code+4294967296 }else{ $code } }\n';

/**
 * `run --stream` in PowerShell (L24b §5.6): a program with the streams of the connection, frames on
 * the input, and an end after ten seconds without a sign of the desktop.
 */
export const STREAM = `${UNSIGNED}$r=ConvertFrom-Json (Read-Text $kodaIn)
if($r.mark){ Put $Out "$($r.mark)\`n" }
try{
  $start=Prepare $r
  $start.RedirectStandardInput=$true
  # The first line belongs to this script, so what the program says there goes through it.
  $start.RedirectStandardError=$true
  $child=[Diagnostics.Process]::Start($start)
}catch{ Refuse (Word $_) }
if($r.mark){ Put $Err "$($r.mark)\`n" }
Put $Err "$($child.Id) $(Micros $child.StartTime)\`n"
$errors=$child.StandardError.BaseStream.CopyToAsync($Err)
$feed=$child.StandardInput.BaseStream
$queue=New-Object Collections.Queue
$buffer=New-Object byte[] 65536
$held=''
$close=$false; $shut=$false; $lost=$false; $dirty=$false
$writing=$null
$heard=[Diagnostics.Stopwatch]::StartNew()
$reading=$kodaIn.ReadAsync($buffer,0,$buffer.Length)
while(-not $child.HasExited){
  if($writing -and $writing.IsCompleted){
    # The program reads no more. What still comes for it is dropped.
    if($writing.IsFaulted){ $close=$true; $queue.Clear(); $dirty=$false }
    $writing=$null
  }
  if(-not $writing -and -not $shut){
    if($queue.Count -gt 0){ $data=$queue.Dequeue(); $dirty=$true; $writing=$feed.WriteAsync($data,0,$data.Length) }
    elseif($dirty){ $dirty=$false; $writing=$feed.FlushAsync() }
    elseif($close){ $shut=$true; try{ $feed.Close() }catch{} }
  }
  if($lost -or $heard.ElapsedMilliseconds -ge 10000){ $lost=$true; End-Tree $child.Id; break }
  $pause=50
  if($writing){ $pause=5 }
  try{ if(-not $reading.Wait($pause)){ continue } }catch{ $lost=$true; continue }
  if($reading.Result -eq 0){ $lost=$true; continue }
  $held+=[Text.Encoding]::ASCII.GetString($buffer,0,$reading.Result)
  while(($cut=$held.IndexOf("\`n")) -ge 0){
    $frame=$held.Substring(0,$cut)
    $held=$held.Substring($cut+1)
    if($frame -eq 'H0000'){ $heard.Restart() }
    elseif($frame -eq 'C0000'){ $close=$true }
    elseif($frame -eq 'T0000'){}
    elseif($frame -match '^D(\\d{4}):([A-Za-z0-9+/=]*)$' -and $Matches[2].Length -eq [int]$Matches[1]){
      if(-not $close){ $queue.Enqueue([Convert]::FromBase64String($Matches[2])) }
    }else{ $lost=$true }
  }
  if($held.Length -gt 8192){ $lost=$true }
  $reading=$kodaIn.ReadAsync($buffer,0,$buffer.Length)
}
$null=$child.WaitForExit(5000)
try{ $null=$errors.Wait(2000) }catch{}
$code=125
if(-not $lost){ $code=$child.ExitCode }
if($r.mark){ Put $Err "$($r.mark) end $(Unsigned $code)\`n" }
exit $code
`;

/**
 * A program on the console of the connection. It ends when `<id>.hb` does not change for ten
 * seconds or is gone. The console gives Ctrl+C to this script too, which then goes on in the
 * `finally` of the call that was stopped.
 */
export const CONSOLE = `${UNSIGNED}$r=ConvertFrom-Json $request
$at=Join-Path (Native $r.dir) $r.id
try{ $start=Prepare $r; $child=[Diagnostics.Process]::Start($start) }catch{ Refuse (Word $_) }
function Put-File([string]$ending,[string]$words){ [IO.File]::WriteAllText("$at.$ending.tmp","$words\`n"); [IO.File]::Move("$at.$ending.tmp","$at.$ending") }
Put-File 'pid' "$($child.Id) $(Micros $child.StartTime)"
$heard=[Diagnostics.Stopwatch]::StartNew()
$seen=@{at=[DateTime]::MinValue}
function Wait-Child {
  $over=$false
  try{
    while(-not $child.WaitForExit(500)){
      $now=$null
      if([IO.File]::Exists("$at.hb")){ $now=[IO.File]::GetLastWriteTimeUtc("$at.hb") }
      if($now -and $now -ne $seen.at){ $seen.at=$now; $heard.Restart() }
      if(-not $now -or $heard.ElapsedMilliseconds -ge 10000){ End-Tree $child.Id; $null=$child.WaitForExit(5000); exit 125 }
    }
    Put-File 'status' "$(Unsigned $child.ExitCode)"
    $over=$true
  }finally{ if(-not $over){ Wait-Child } }
}
Wait-Child
exit $child.ExitCode
`;
