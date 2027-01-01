/**
 * Pieces of the scripts that a Windows host runs (L24b §5.30). They run in Windows PowerShell 5.1
 * and in 7. Everything they say is written as UTF-8 bytes, since the console of a host has a code
 * page of its own. A path crosses the link as Windows writes it, through `Native` and `Wire`.
 */

/** One text for PowerShell, whatever it holds. It also reads curly quotes as quotes. */
export const psq = (text: string): string =>
  "'" + text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'";

export const psList = (texts: readonly string[]): string => `@(${texts.map(psq).join(',')})`;

/** When a process of this host has started, or nothing. */
export const STARTED = `# Microseconds since 1970. A division of two large numbers would round.
function Micros([DateTime]$at){ $ticks=$at.ToUniversalTime().Ticks-621355968000000000; [long](($ticks-$ticks%10)/10) }
function Started([int]$id){ try{ [string](Micros (Get-Process -Id $id).StartTime) }catch{ '' } }
`;

/** `$kodaIn` is the input after the line of the script. The bootstrap opened it. */
export const COMMON = `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$Text=New-Object Text.UTF8Encoding $false
$Out=[Console]::OpenStandardOutput()
$Err=[Console]::OpenStandardError()
function Native([string]$path){ $path }
function Wire([string]$path){ $path }
function Own-Sid { [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
function Put($to,[string]$words){ $bytes=$Text.GetBytes($words); $to.Write($bytes,0,$bytes.Length); $to.Flush() }
${STARTED}function Is-Link($item){ ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 }
function Words([string]$path){
  try{ $file=New-Object IO.FileStream $path,'Open','Read','ReadWrite,Delete' }catch{ return '' }
  try{ (New-Object IO.StreamReader $file).ReadToEnd().Trim() }finally{ $file.Dispose() }
}
`;

/** Folders of this desktop that nobody else enters. */
export const FOLDERS = `function Folder([string]$path){
  if(-not (Test-Path -LiteralPath $path)){ $null=[IO.Directory]::CreateDirectory($path) }
  $item=Get-Item -LiteralPath $path -Force
  if(-not $item.PSIsContainer -or (Is-Link $item)){ throw 'koda-link' }
}
function Secure([string]$path){
  $null=& icacls.exe $path '/inheritance:r' '/grant:r' ('*'+(Own-Sid)+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '/Q'
  if($LASTEXITCODE -ne 0){ throw 'koda-acl' }
}
# A link goes, and never what it leads to.
function Remove-Tree([string]$path){
  try{ $item=Get-Item -LiteralPath $path -Force }catch{ return }
  if($item.PSIsContainer){
    if(-not (Is-Link $item)){ foreach($one in [IO.Directory]::GetFileSystemEntries($path)){ Remove-Tree $one } }
    [IO.Directory]::Delete($path,$false)
  }else{
    if($item.Attributes -band [IO.FileAttributes]::ReadOnly){ $item.Attributes='Normal' }
    [IO.File]::Delete($path)
  }
}
# Without the limit of 259 characters, where this .NET takes such a name.
function Long([string]$path){ $long='\\\\?\\'+$path; if([IO.Directory]::Exists($long)){ return $long }; $path }
function Erase-Folder([string]$path){
  Remove-Tree (Long $path)
  if([IO.Directory]::Exists($path)){ Remove-Tree $path }
}
# Something may hold a file for a moment: a scanner, or a program that is about to end.
function Again([scriptblock]$work){
  for($try=1;;$try++){ try{ & $work; return }catch{ if($try -ge 10){ throw }; Start-Sleep -Milliseconds 300 } }
}
function Why($failure){
  $words="$failure"
  if($words -match '^koda-(\\w+)$'){ return $Matches[1] }
  $code=$failure.Exception
  while($code.InnerException){ $code=$code.InnerException }
  if(($code.HResult -band 0xffff) -in 39,112){ return 'disk_full' }
  if($code -is [UnauthorizedAccessException]){ return 'denied' }
  'failed'
}
`;

/** One function of Windows that PowerShell has no word for. Nothing is compiled or written down. */
export const NATIVE_CALL = `function Native-Call([string]$dll,[string]$name,[type]$gives,[type[]]$takes){
  $import=[Runtime.InteropServices.DllImportAttribute]
  $module=[Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly((New-Object Reflection.AssemblyName 'Koda'),'Run').DefineDynamicModule('Koda')
  $type=$module.DefineType('Koda.Call','Public,Class')
  $call=$type.DefineMethod($name,'Public,Static',$gives,$takes)
  $fields=[Reflection.FieldInfo[]]@($import.GetField('CharSet'),$import.GetField('SetLastError'))
  $given=[object[]]@([Runtime.InteropServices.CharSet]::Unicode,$true)
  $from=$import.GetConstructor([type[]]@([string]))
  $call.SetCustomAttribute([Reflection.Emit.CustomAttributeBuilder]::new($from,[object[]]@($dll),$fields,$given))
  $type.CreateType()
}
`;

/**
 * The user of a program, as a SID, or nothing for a program that this user may not ask about. WMI
 * would say it only to an administrator (R5662). What is opened here ends with the script.
 */
export const OWNER = `$token=Native-Call 'advapi32.dll' 'OpenProcessToken' ([bool]) ([type[]]@([IntPtr],[int],[byte[]]))
function Owner-Of($program){
  $said=New-Object byte[] 8
  try{
    if($token::OpenProcessToken($program.Handle,8,$said)){
      (New-Object Security.Principal.WindowsIdentity ([IntPtr][BitConverter]::ToInt64($said,0))).User.Value
    }
  }catch{}
}
`;

/** `$room` is the memory of the computer and what of it is free, in bytes, or nothing. */
export const MEMORY = `$status=Native-Call 'kernel32.dll' 'GlobalMemoryStatusEx' ([bool]) ([type[]]@([byte[]]))
$said=New-Object byte[] 64
$said[0]=64
$room=$null
if($status::GlobalMemoryStatusEx($said)){ $room=@([BitConverter]::ToUInt64($said,8),[BitConverter]::ToUInt64($said,16)) }
`;

/**
 * Ends a process and everything that it has started. `taskkill /T` asks WMI who started what, and
 * WMI answers no user of an SSH session who is not an administrator (R5576). The system itself tells
 * each user the parent of their own processes. The number of a parent that is gone may be another's
 * by now, so a child is one that has started after it. For the same reason a caller that waited says
 * when its process began (R5441). One that holds the process open needs not, because Windows gives
 * its number to nobody else.
 */
export const END_TREE = `${NATIVE_CALL}function Parents {
  $ask=Native-Call 'ntdll.dll' 'NtQueryInformationProcess' ([int]) ([type[]]@([IntPtr],[int],[byte[]],[int],[IntPtr]))
  $of=@{}
  foreach($one in [Diagnostics.Process]::GetProcesses()){
    try{
      $said=New-Object byte[] 48
      if($ask::NtQueryInformationProcess($one.Handle,0,$said,48,[IntPtr]::Zero) -eq 0){ $of[$one.Id]=[int][BitConverter]::ToInt64($said,40) }
    }catch{}
    $one.Dispose()
  }
  $of
}
function End-One([int]$id,[string]$at){
  try{ $one=[Diagnostics.Process]::GetProcessById($id) }catch{ return }
  # The number stays with the process while this holds it.
  try{ $null=$one.Handle }catch{}
  try{ if((Started $id) -eq $at){ $one.Kill() } }catch{}
  $one.Dispose()
}
function End-Tree([int]$id,[string]$at=(Started $id)){
  if(-not $at -or (Started $id) -ne $at){ return }
  $tree=@{$id=$at}
  for($n=0;$n -lt 20;$n++){
    $parents=Parents
    do{
      $more=$false
      foreach($one in @($parents.Keys)){
        $from=$parents[$one]
        if($one -eq $PID -or $tree.ContainsKey($one) -or -not $tree.ContainsKey($from)){ continue }
        $at=Started $one
        if($at -and [long]$at -ge [long]$tree[$from]){ $tree[$one]=$at; $more=$true }
      }
    }while($more)
    # A process can start another one until it ends, so the last look finds nobody.
    $left=@($tree.Keys | Where-Object { (Started $_) -eq $tree[$_] })
    if($left.Count -eq 0){ return }
    foreach($one in $left){ End-One $one $tree[$one] }
    Start-Sleep -Milliseconds 50
  }
}
`;
