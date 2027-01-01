# Spike: starting and leaving work on a Windows host (M10, packages H2 and W)

Win32-OpenSSH on the hosted runner `windows-latest`, once with PowerShell 5.1 and once with PowerShell 7
as the shell of the server, in the job `ssh-windows`. The decisions are R4658 and R5295 to R5298.

## What a command may leave behind

The server puts each session into a Job Object and ends it with the connection. A process survives
only outside that job.

| Way                                              | A user without administrator rights        |
| ------------------------------------------------ | ------------------------------------------ |
| `CREATE_BREAKAWAY_FROM_JOB`                      | Works. The job of Win32-OpenSSH allows it. |
| Scheduled task that runs without a login (`S4U`) | Refused: "Access is denied".               |
| WMI, `Win32_Process.Create`                      | Refused over a network login.              |

So the first way is the first that Koda tries. `koda-winsup detach` has it as a call of the system. Tier
2 has no program of Koda, so PowerShell builds a type in memory and calls `CreateProcessW` through it.
Tasks and WMI come after it, for servers whose job does not allow the flag. All ways together have 22
seconds, because the first command of a connection waits for them.

## PowerShell as the only shell

- `powershell.exe` 5.1 is on every Windows and answers the same whatever the shell of the server is. Each
  start of it costs far more than one question, so a helper that answers many in one process is worth
  its place.
- The command line goes through the shell of the server first. Only words that every shell leaves alone
  are in it, and the script comes through the input.

## What NTFS does

- The listing of a folder has the times that the parent knows of its folders. NTFS writes those later, so
  a folder has to be asked itself.
- A program that is about to end can still hold a file open. A folder is removed with several tries.

## What was not seen

- A host that belongs to a domain, a policy that forbids types built in memory (`ConstrainedLanguage`),
  and an antivirus program that looks at them.
- Windows Server 2019 and Windows 10 with the OpenSSH that they bring.
