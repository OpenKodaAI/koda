import { END_TREE } from '../shell';

/** What the scripts of tier 2 share (L24b §5.30): requests, refusals and how a program starts. */

/** Reads the request and answers in the words of `koda-winsup.exe`. */
export const REQUEST = `function Read-Text($from){
  $line=New-Object IO.MemoryStream
  while(($byte=$from.ReadByte()) -ge 0 -and $byte -ne 10){ $line.WriteByte($byte) }
  $Text.GetString($line.ToArray())
}
function Json($value){ ConvertTo-Json -InputObject $value -Compress -Depth 6 }
function Answer($value){ Put $Out ((Json $value)+"\`n") }
function Word($failure){
  if("$failure" -match '^koda-(\\w+)$'){ return $Matches[1] }
  $at=$failure.Exception
  while($at.InnerException){ $at=$at.InnerException }
  if($at -is [IO.FileNotFoundException] -or $at -is [IO.DirectoryNotFoundException] -or $at -is [Management.Automation.ItemNotFoundException]){ return 'not_found' }
  if($at -is [UnauthorizedAccessException]){ return 'denied' }
  $code=$at.HResult -band 0xffff
  if($at -is [ComponentModel.Win32Exception]){ $code=$at.NativeErrorCode }
  switch($code){
    {$_ -in 2,3}{ return 'not_found' }
    5{ return 'denied' }
    {$_ -in 32,33}{ return 'in_use' }
    {$_ -in 39,112}{ return 'disk_full' }
    {$_ -in 80,183}{ return 'exists' }
    1314{ return 'privilege' }
  }
  'system'
}
function Refuse([string]$word){
  if($r.mark){ Put $Err "$($r.mark) fail $word\`n" }else{ Answer @{error=$word;code=0} }
  exit 1
}
${END_TREE}$r=$null
`;

/**
 * A program with exactly the variables of the request. The command line is built with the rules of
 * `CommandLineToArgvW`. On the line of a batch file each argument is in quotes: a quote in it is
 * doubled, a `%` cannot begin the name of a variable, and a line break is refused, so no argument is
 * ever read as a command. `/v:off` counts in the batch file too, where `!x!` would else be a variable
 * (R5351). `batch_text` in `helpers/winsup/command.c` does the same.
 */
export const PREPARE = `function Quote([string]$text){
  if($text -ne '' -and $text -notmatch '[\\s"]'){ return $text }
  $text=[regex]::Replace($text,'(\\\\*)"','$1$1\\"')
  '"'+[regex]::Replace($text,'(\\\\+)$','$1$1')+'"'
}
function Batch-Text([string]$text){
  if($text -match '[\\r\\n]'){ throw 'koda-system' }
  $text=[regex]::Replace($text,'(\\\\*)"','$1$1""')
  $text=[regex]::Replace($text,'(\\\\+)$','$1$1')
  '"'+$text.Replace('%','%%cd:~,%')+'"'
}
function Find-Program([string]$name,[string]$path){
  if($name -match '^([A-Za-z]:[\\\\/]|\\\\\\\\)'){
    if(Test-Path -LiteralPath (Native $name) -PathType Leaf){ return (Native $name) }
    throw 'koda-not_found'
  }
  if($name -eq '' -or $name -match '[\\\\/:"]'){ throw 'koda-not_found' }
  $endings='.exe','.com','.cmd','.bat'
  if($name.Contains('.')){ $endings=@('') }
  foreach($folder in $path.Split([IO.Path]::PathSeparator)){
    # An empty or relative folder would be one that a project controls.
    if($folder -eq '' -or -not [IO.Path]::IsPathRooted($folder)){ continue }
    foreach($ending in $endings){
      $file=[IO.Path]::Combine($folder,$name+$ending)
      if([IO.File]::Exists($file)){ return $file }
    }
  }
  throw 'koda-not_found'
}
function Prepare($r){
  $start=New-Object Diagnostics.ProcessStartInfo
  $all=$start.EnvironmentVariables
  $all.Clear()
  foreach($name in $r.keep){ $value=[Environment]::GetEnvironmentVariable($name); if($value){ $all[$name]=$value } }
  foreach($one in $r.env){
    $cut=$one.IndexOf('=',1)
    if($cut -lt 1){ throw 'koda-request' }
    foreach($name in @($all.Keys)){ if($name -eq $one.Substring(0,$cut)){ $all.Remove($name) } }
    $all[$one.Substring(0,$cut)]=$one.Substring($cut+1)
  }
  $path=''
  foreach($name in $all.Keys){ if($name -eq 'PATH'){ $path=$all[$name] } }
  $start.FileName=Find-Program $r.argv[0] $path
  $rest=@($r.argv | Select-Object -Skip 1)
  if($start.FileName -match '\\.(cmd|bat)$'){
    $line=@(@($start.FileName)+$rest | ForEach-Object { Batch-Text $_ }) -join ' '
    $start.FileName=[IO.Path]::Combine([Environment]::SystemDirectory,'cmd.exe')
    $start.Arguments='/e:on /v:off /d /s /c "'+$line+'"'
  }else{ $start.Arguments=(@($rest | ForEach-Object { Quote $_ }) -join ' ') }
  $start.WorkingDirectory=Native $r.cwd
  if(-not [IO.Directory]::Exists($start.WorkingDirectory)){ throw 'koda-not_found' }
  $start.UseShellExecute=$false
  $start
}
`;
