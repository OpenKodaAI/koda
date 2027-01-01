# Spike: the user's own `ssh` as a transport (M10, package B3)

OpenSSH 9.6 as client on Linux, OpenSSH 8.4 of Debian 11 as server in a container without a
network. What names another version comes from the notes of its release. The decisions are R4862 to
R4867 and [ADR 0198](../../adr/0198-two-ways-over-ssh.md).

## One connection for all commands

| Fact                                                                                                        | What Koda does with it                                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `-M -N` with a `ControlPath` holds a connection, and `ssh -S <path>` opens a session of it in milliseconds. | One master for each host, and one short client for each command.                                                           |
| A client whose socket is gone makes a connection of its own without a word.                                 | Each client gets `BatchMode=yes`, `ProxyCommand=/bin/false` and `ConnectTimeout=1`, so there is no way for a second one.   |
| A client reads the file of the user again.                                                                  | Each client gets `-F none`. The connection already has what the file says.                                                 |
| A control socket may have about 100 characters. The data folder of a Mac takes most of them.                | A private folder for temporary files.                                                                                      |
| `ControlPersist` leaves the master behind when Koda ends.                                                   | `ControlPersist=no` and `ForkAfterAuthentication=no`. The master is a child of Koda.                                       |
| The client ends with 255 for itself, and a command may end with 255 too.                                    | After a 255 Koda asks the master with `-O check`.                                                                          |
| The words of `ssh` and of the command share one stream for errors.                                          | `-E <file>` sends those of `ssh` to a named pipe that Koda reads.                                                          |
| "Opened" is only in the debug words: `master session id`.                                                   | `-v`, and a session counts as open only after that line. "open refused" means that the server has no room for another one. |

## Who decides about the key

`KnownHostsCommand` (OpenSSH 8.5) runs a program with the key of the server and takes the lines that it
prints as the only known ones. Koda prints the line when its own check has accepted the key. With
`StrictHostKeyChecking=yes` and both files at `/dev/null` nobody else decides, and nothing is written
into the files of the user. In the log no request of a login stands before that answer.

`ssh -G` prints what the file makes of a name. It runs `Match exec` for that. An option that the
installed version does not know is an error there, so the same call shows whether `KnownHostsCommand`
exists.

## Questions

`BatchMode=yes` also turns off questions that Koda could answer from its vault. So it stays off for the
master, and `SSH_ASKPASS_REQUIRE=force` sends each question to a program of Koda, with the words of
`ssh` as its argument. Before OpenSSH 8.4 that variable does not exist, and the program is asked only
without a terminal and with `DISPLAY` set.

## A forwarded agent

`ForwardAgent=yes` on the shared connection gives the server the agent for as long as the connection
lasts, whichever command asked for it. The one kind of Git call that needs it gets a master of its own.

## What was not seen

- The client of macOS and hardware keys, GSSAPI and PKCS#11.
- The client of Windows has no `ControlMaster` in any version, so this way is not offered there.
