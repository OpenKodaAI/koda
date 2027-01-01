/**
 * `fs` in PowerShell (L24b §5.30): one request on each line and one answer for each. A path is
 * walked name by name, so each junction and each link on the way is seen.
 */
export const FILES = `$Epoch=621355968000000000
function Place($path){
  if("$path" -notmatch '^[A-Za-z]:[\\\\/]'){ throw 'koda-path' }
  Native $path
}
function Target($item){
  if(-not (Is-Link $item)){ return $null }
  $item=Get-Item -LiteralPath $item.FullName -Force
  if(-not $item.LinkType){ return $null }
  [string](@($item.Target)[0])
}
# The name as the folder has it, whatever its spelling. A short name becomes the long one.
function True-Name([string]$folder,[string]$name){
  try{ $all=[IO.Directory]::GetFileSystemEntries($folder,$name) }catch [UnauthorizedAccessException]{ return $name }
  foreach($one in $all){ if([IO.Path]::GetFileName($one) -eq $name){ return [IO.Path]::GetFileName($one) } }
  if($all.Length -eq 1){ return [IO.Path]::GetFileName($all[0]) }
  $name
}
function Real([string]$path,[int]$deep){
  if($deep -gt 40){ throw 'koda-system' }
  $now=[IO.Path]::GetPathRoot($path)
  foreach($name in $path.Substring($now.Length).Split([char[]]'\\/',[StringSplitOptions]::RemoveEmptyEntries)){
    if($name -eq '.'){ continue }
    if($name -eq '..'){ $up=[IO.Path]::GetDirectoryName($now); if($up){ $now=$up }; continue }
    $name=True-Name $now $name
    $item=Get-Item -LiteralPath ([IO.Path]::Combine($now,$name)) -Force
    $to=Target $item
    if($to){ $now=Real ([IO.Path]::Combine($now,$to)) ($deep+1) }else{ $now=[IO.Path]::Combine($now,$name) }
  }
  $now
}
function Describe($item){
  $to=Target $item
  $kind='file'; $size=0
  if($null -ne $to){ $kind='symlink'; $to=Wire $to }elseif($item -is [IO.DirectoryInfo]){ $kind='dir' }else{ $size=$item.Length }
  $ticks=$item.LastWriteTimeUtc.Ticks-$Epoch
  @{kind=$kind;size=$size;mtimeMs=[long](($ticks-$ticks%10000)/10000);target=$to;name=$item.Name}
}
function Taken([string]$path){ try{ $null=[IO.File]::GetAttributes($path); $true }catch{ $false } }
# The names go to the shell as variables, after it has read its line.
function Make-Link([string]$path,[string]$target,[string]$kind){
  if(Taken $path){ throw 'koda-exists' }
  $env:KODA_LINK=$path; $env:KODA_TARGET=$target
  & { $ErrorActionPreference='Continue'; & "$([Environment]::SystemDirectory)\\cmd.exe" /d /v:on /s /c ('mklink '+$kind+' "!KODA_LINK!" "!KODA_TARGET!"') 2>&1 | Out-Null }
  # Its words are in the language of the host, so only the outcome counts.
  if(-not (Taken $path)){ if($kind -eq '/J'){ throw 'koda-denied' }; throw 'koda-privilege' }
}
function Copy-Tree([string]$from,[string]$to){
  $item=Get-Item -LiteralPath $from -Force
  $leads=Target $item
  if($null -ne $leads){
    $kind=''
    if($item -is [IO.DirectoryInfo]){ $kind='/D' }
    if((Get-Item -LiteralPath $from -Force).LinkType -eq 'Junction'){ $kind='/J' }
    Make-Link $to $leads $kind
    return 1
  }
  if($item -isnot [IO.DirectoryInfo]){ [IO.File]::Copy($from,$to,$false); return 1 }
  $null=[IO.Directory]::CreateDirectory($to)
  $count=1
  foreach($one in [IO.Directory]::GetFileSystemEntries($from)){ $count+=Copy-Tree $one ([IO.Path]::Combine($to,[IO.Path]::GetFileName($one))) }
  $count
}
function Copy-New([string]$from,[string]$to){
  if(Taken $to){ throw 'koda-exists' }
  $sign=[string][IO.Path]::DirectorySeparatorChar
  if([IO.Directory]::Exists($from) -and ((Real ([IO.Path]::GetDirectoryName($to)) 0)+$sign).StartsWith((Real $from 0)+$sign,'OrdinalIgnoreCase')){ throw 'koda-system' }
  try{ Copy-Tree $from $to }catch{ $why=$_; try{ Remove-Tree $to }catch{}; throw $why }
}
function Move-New([string]$from,[string]$to){
  if(Taken $to){ throw 'koda-exists' }
  if([IO.Path]::GetPathRoot($from) -ne [IO.Path]::GetPathRoot($to)){ $count=Copy-New $from $to; Remove-Tree $from; return $count }
  if([IO.Directory]::Exists($from)){ [IO.Directory]::Move($from,$to) }else{ [IO.File]::Move($from,$to) }
  1
}
function Put-Over([string]$from,[string]$to){
  if([IO.Directory]::Exists($from)){ if(Taken $to){ throw 'koda-exists' }; [IO.Directory]::Move($from,$to) }
  elseif(Taken $to){ [IO.File]::Replace($from,$to,[NullString]::Value) }
  else{ [IO.File]::Move($from,$to) }
  1
}
function One($ask){
  switch -CaseSensitive ($ask.op){
    'realpath'{ return @{path=(Wire (Real (Place $ask.path) 0))} }
    'lstat'{ return (Describe (Get-Item -LiteralPath (Place $ask.path) -Force)) }
    'list'{
      $all=New-Object Collections.ArrayList
      foreach($item in (New-Object IO.DirectoryInfo (Place $ask.path)).GetFileSystemInfos()){
        # NTFS writes the time of a folder into its parent later, so the folder itself is asked.
        if($item -is [IO.DirectoryInfo]){ $item.Refresh() }
        $about=Describe $item
        $null=$all.Add(@($about.name,$about.kind,$about.size,$about.mtimeMs))
      }
      return @{entries=$all}
    }
    'free'{ return @{count=(New-Object IO.DriveInfo ([IO.Path]::GetPathRoot((Place $ask.path)))).AvailableFreeSpace} }
    'rename'{ return @{count=(Put-Over (Place $ask.from) (Place $ask.to))} }
    'move'{ return @{count=(Move-New (Place $ask.from) (Place $ask.to))} }
    'copy'{ return @{count=(Copy-New (Place $ask.from) (Place $ask.to))} }
    'symlink'{
      $kind=''
      if($ask.dir){ $kind='/D' }
      Make-Link (Place $ask.path) (Native $ask.target) $kind
      return @{count=1}
    }
  }
  throw 'koda-request'
}
while($line=Read-Text $kodaIn){
  try{ Answer (One (ConvertFrom-Json $line)) }catch{ Answer @{error=(Word $_);code=0} }
}
exit 0
`;
