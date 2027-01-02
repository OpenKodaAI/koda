# L29 AC 20 [windows-ci]: installs Koda and takes it away again, with and without its data, and with a
# program that never ends. Windows PowerShell and not pwsh: only it writes a program with Add-Type.
$ErrorActionPreference = 'Stop'
$setup = (Get-ChildItem release/Koda-Setup-*.exe)[0].FullName
$home2 = "$env:LOCALAPPDATA\Programs\Koda"; $data = "$env:APPDATA\Koda"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Install {
  Start-Process $setup '/S' -Wait
  New-Item -ItemType Directory -Force $data | Out-Null; Set-Content "$data\canary.txt" 'x'
  Set-ItemProperty $run 'dev.koda.app' "`"$home2\Koda.exe`" --hidden"
  schtasks /Create /TN '\Koda\Wake' /TR 'cmd /c exit' /SC ONCE /ST 23:59 /F | Out-Null
  New-Item -Force 'HKCU:\Software\Classes\koda\shell\open\command' -Value "`"$home2\Koda.exe`" `"%1`"" | Out-Null
}
function Remove($flag, $code, $keeps) {
  # `_?=` keeps the uninstaller in its place, so that the wait is for the real one.
  $p = Start-Process "$home2\Uninstall Koda.exe" "/S $flag _?=$home2" -Wait -PassThru
  if ($p.ExitCode -ne $code) { throw "exit $($p.ExitCode), not $code" }
  if (Test-Path "$home2\Koda.exe") { throw 'the program is still there' }
  if ((Test-Path "$data\canary.txt") -ne $keeps) { throw "data kept: not $keeps" }
  if (Get-ScheduledTask -TaskPath '\Koda\' -TaskName Wake -ErrorAction SilentlyContinue) { throw 'the task is still there' }
  if ((Get-ItemProperty $run).'dev.koda.app') { throw 'the login item is still there' }
  if (Test-Path 'HKCU:\Software\Classes\koda') { throw 'koda:// is still there' }
}
# Something has the program open for a while after Koda ended, as a helper of it can. It still goes.
function Hold {
  $job = Start-Job -ArgumentList "$home2\Koda.exe", $run {
    param($exe, $run)
    $file = [IO.File]::Open($exe, 'Open', 'Read', 'Read'); 'held'
    while ((Get-ItemProperty $run).'dev.koda.app') { Start-Sleep -Milliseconds 100 }
    Start-Sleep 8; $file.Close()
  }
  while (-not (Receive-Job $job)) { Start-Sleep -Milliseconds 100 }
}
Install; Hold; Remove '' 0 $true
Install; Remove '--wipe-data' 0 $false
# A program in its place that never ends: after 70 s the data is still there, and it says so (2).
Install
Remove-Item "$home2\Koda.exe"
Add-Type -OutputType WindowsApplication -OutputAssembly "$home2\Koda.exe" -TypeDefinition 'class P { static void Main() { System.Threading.Thread.Sleep(600000); } }'
Remove '--wipe-data' 2 $true
