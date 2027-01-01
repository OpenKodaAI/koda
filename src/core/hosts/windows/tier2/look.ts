/** `proc`, `ports` and `watch` in PowerShell (L24b §5.30). */

export const PROC = `$r=ConvertFrom-Json (Read-Text $kodaIn)
$when=Started $r.pid
if($when){ Answer @{pid=[long]$r.pid;created=[long]$when} }else{ Answer @{pid=$null;created=$null} }
`;

/**
 * Who listens, and every program with its parent. PowerShell asks WMI for both, and WMI answers no
 * user of an SSH session who is not an administrator (R5578). The functions behind it answer all.
 * The numbers are places in `MIB_TCPROW_OWNER_PID`, `MIB_TCP6ROW_OWNER_PID` and `PROCESSENTRY32W` of
 * a 64-bit Windows.
 */
export const PORTS = `$null=Read-Text $kodaIn
$sockets=New-Object Collections.ArrayList
function Listeners([int]$family,[int]$row,[int]$bytes,[int]$at,[int]$who){
  $ask=Native-Call 'iphlpapi.dll' 'GetExtendedTcpTable' ([uint32]) ([type[]]@([byte[]],[int].MakeByRefType(),[bool],[int],[int],[int]))
  $room=32768
  for($try=0;$try -lt 8;$try++){
    $table=New-Object byte[] $room
    $code=$ask::GetExtendedTcpTable($table,[ref]$room,$false,$family,3,0)
    if($code -ne 122){ break }
    # The table can grow between two calls.
    $room+=4096
  }
  # A host without IPv6 has no second table, and that is no failure.
  if($code -ne 0){ if($family -eq 2){ throw 'koda-system' }; return }
  for($n=[BitConverter]::ToInt32($table,0);$n -gt 0;$n--){
    $from=4+$row*($n-1)
    $address=New-Object byte[] $bytes
    [Array]::Copy($table,$from+$at,$address,0,$bytes)
    # The number of a port is written as the network does.
    $port=$from+$at+$bytes
    if($bytes -eq 16){ $port+=4 }
    $null=$sockets.Add(@{address=([Net.IPAddress]::new($address)).ToString();port=$table[$port]*256+$table[$port+1];pid=[long][BitConverter]::ToUInt32($table,$from+$who)})
  }
}
$parents=New-Object Collections.ArrayList
function Programs {
  $takes=[type[]]@([IntPtr],[byte[]])
  $first=Native-Call 'kernel32.dll' 'Process32FirstW' ([bool]) $takes
  $next=Native-Call 'kernel32.dll' 'Process32NextW' ([bool]) $takes
  $look=Native-Call 'kernel32.dll' 'CreateToolhelp32Snapshot' ([IntPtr]) ([type[]]@([uint32],[uint32]))
  $all=$look::CreateToolhelp32Snapshot(2,0)
  $one=New-Object byte[] 568
  [BitConverter]::GetBytes(568).CopyTo($one,0)
  for($more=$first::Process32FirstW($all,$one);$more;$more=$next::Process32NextW($all,$one)){
    $name=[Text.Encoding]::Unicode.GetString($one,44,520)
    $null=$parents.Add(@([long][BitConverter]::ToUInt32($one,8),[long][BitConverter]::ToUInt32($one,32),$name.Substring(0,$name.IndexOf([char]0))))
  }
}
try{ Listeners 2 24 4 4 20; Listeners 23 56 16 0 52; Programs }catch{ Refuse (Word $_) }
Answer @{sockets=$sockets;parents=$parents}
`;

/**
 * The host compares its own files, so no list of them crosses the link. A link is one entry and
 * nobody looks behind it.
 */
export const WATCH = `$r=ConvertFrom-Json (Read-Text $kodaIn)
$root=Native $r.roots[0]
$every=[Math]::Max(500,[int]$r.everyMs)
function Entries {
  $seen=New-Object 'Collections.Generic.Dictionary[string,string]'
  $left=New-Object Collections.Generic.Stack[string]
  $left.Push($root)
  while($left.Count){
    $folder=$left.Pop()
    try{ $all=(New-Object IO.DirectoryInfo $folder).GetFileSystemInfos() }catch{ continue }
    foreach($item in $all){
      $name=$item.FullName.Substring($root.Length).TrimStart('\\','/')
      $size=0
      if($item -is [IO.FileInfo]){ $size=$item.Length }
      elseif(-not (Is-Link $item)){ if($item.Name -ne '.git'){ $left.Push($item.FullName) }; $size=-1 }
      $seen[$name]="$($item.LastWriteTimeUtc.Ticks) $size"
    }
  }
  ,$seen
}
if(-not [IO.Directory]::Exists($root)){ Answer @{error='not_found';code=0}; exit 1 }
$rest=New-Object byte[] 256
$leaving=$kodaIn.ReadAsync($rest,0,256)
$before=Entries
Answer @{ready=$true}
while($true){
  if($leaving.Wait([int][Math]::Max($every,$before.Count/2))){ if($leaving.Result -eq 0){ exit 0 }; $leaving=$kodaIn.ReadAsync($rest,0,256) }
  if(-not [IO.Directory]::Exists($root)){ Answer @{root=0;gone=$true}; exit 0 }
  $now=Entries
  $changes=New-Object Collections.ArrayList
  foreach($name in $now.Keys){
    if(-not $before.ContainsKey($name)){ $null=$changes.Add(@('add',$name)) }
    elseif($before[$name] -ne $now[$name] -and -not $now[$name].EndsWith(' -1')){ $null=$changes.Add(@('change',$name)) }
  }
  foreach($name in $before.Keys){ if(-not $now.ContainsKey($name)){ $null=$changes.Add(@('remove',$name)) } }
  $before=$now
  if($changes.Count -gt 1000){ Answer @{root=0;lost=$true} }
  elseif($changes.Count){ Answer @{root=0;changes=$changes} }
}
`;
