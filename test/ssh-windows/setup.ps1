# Turns the hosted Windows runner into a remote computer for the tests (L28 §5.3 (d)).
# It starts the runner's own OpenSSH Server on 127.0.0.1 with a user and a key of this job only, and
# writes what the tests need to a file. It runs in the CI job `ssh-windows` and nowhere else.
param(
  [Parameter(Mandatory = $true)][string]$Report,
  [ValidateSet('pwsh', 'powershell')][string]$Shell = 'powershell'
)
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'This script changes the machine. It runs on a hosted runner only.' }

$capability = Get-WindowsCapability -Online -Name 'OpenSSH.Server*'
if ($capability.State -ne 'Installed') { Add-WindowsCapability -Online -Name $capability.Name | Out-Null }

$user = 'kodatest'
$random = [byte[]]::new(24)
[Security.Cryptography.RandomNumberGenerator]::Fill($random)
$password = ConvertTo-SecureString ('aA1!' + [Convert]::ToBase64String($random)) -AsPlainText -Force
if (-not (Get-LocalUser -Name $user -ErrorAction SilentlyContinue)) {
  New-LocalUser -Name $user -Password $password -PasswordNeverExpires | Out-Null
  Add-LocalGroupMember -Group 'Users' -Member $user
}

# The keys stand outside the profile, which Windows creates at the first sign-in only.
$folder = Join-Path $env:ProgramData 'ssh\koda'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$key = Join-Path $env:RUNNER_TEMP 'koda-ssh-key'
Remove-Item -Force -ErrorAction SilentlyContinue $key, "$key.pub"
# This is PowerShell 7.3 or newer, which hands an empty argument on as it is. Quotes inside it would
# be the passphrase.
ssh-keygen -q -t ed25519 -N '' -f $key
if ($LASTEXITCODE -ne 0) { throw 'ssh-keygen failed' }
$authorized = Join-Path $folder $user
Copy-Item "$key.pub" $authorized
icacls $authorized /inheritance:r /grant 'SYSTEM:F' /grant 'BUILTIN\Administrators:F' | Out-Null

@'
Port 2222
ListenAddress 127.0.0.1
PubkeyAuthentication yes
PasswordAuthentication no
AuthorizedKeysFile __PROGRAMDATA__/ssh/koda/%u
AllowTcpForwarding yes
AllowStreamLocalForwarding yes
Subsystem sftp sftp-server.exe
'@ | Set-Content -Encoding ascii (Join-Path $env:ProgramData 'ssh\sshd_config')

$program = if ($Shell -eq 'pwsh') { (Get-Command pwsh.exe).Source }
           else { "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" }
New-Item -Path 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -Value $program -PropertyType String -Force | Out-Null

Restart-Service sshd
$hostKey = Join-Path $env:ProgramData 'ssh\ssh_host_ed25519_key.pub'
@{
  host     = '127.0.0.1'
  port     = 2222
  user     = $user
  key      = $key
  shell    = $Shell
  hostKey  = (Get-Content -Raw $hostKey).Trim()
} | ConvertTo-Json | Set-Content -Encoding utf8 $Report
Get-Service sshd | Format-List Name, Status
