# 0212. A project is a folder, and Git is a fact about it

Accepted · [L20 §5.3.1](../spec/logic/L20-code.md) · [L06 §5.13](../spec/logic/L06-sessions-runs.md) ·
extends [0138](0138-project-writers.md) and [0141](0141-git-run-checkpoints.md)

## Context

`code.addProject` asked Git for the facts of a folder, so a folder without a repository was refused with
`git.not_a_repository`. People keep notes, designs, data and small scripts in plain folders and want
agents to work there. Files, terminals, sessions, instructions and trust never needed Git. Only the
registration did.

## Decision

**One fact.** `repos.git` says whether the folder has a repository, read from the folder. The contract
sends `git: false`, and a repository sends nothing, so older data and clients stay right. Code asks this
fact before Git, and no screen learns it from an error.

**The same rows.** A plain folder is a `repos` row with one primary `worktrees` row. Sessions, terminals,
tasks and channels refer to those ids, so all of them work, and the id outlives a `git init`.

**Any folder but the forbidden ones.** What L03 §5.13 never trusts is refused at once, because nothing
could work there. A folder in a repository or around some is added as it is. Koda does not
move up to the repository: the person chose this folder, and trust must not grow beyond it. The review
says that Git commands there follow the settings of the repository around it, which it does not show.

**A `.git` that leads elsewhere is refused.** The file of a submodule, or a link, makes Git read settings and
hooks from another place. Such a folder is neither a repository that Koda can review nor one without
Git. It is refused when it is added, when it is trusted and when a session starts.

**Git is offered, never forced.** One quiet button runs `git init`. It is absent where a new repository
would hide files from another one.

**Trust survives `git init` only when there is nothing to read.** The yes was given for a folder without
hooks and without a configuration. If the new repository has only what `git init` writes, that is
still true. Everything else goes through the review that a changed configuration already has.

**One writer for shared files.** Linked worktrees share no file. A plain folder is every file below it,
so it shares its writer with the projects inside it and around it.

**Undo is smaller, and the person hears it first.** Without Git, Koda keeps a copy of each file that
its own file tools change. It sees nothing of what a command or an agent CLI writes. The review in which
the person trusts the folder says so, because that is where they give write access.

## Consequences

- A migration adds the column. Rows that exist are repositories.
- The columns of a branch and of an object format hold `HEAD` and `sha1` for a plain folder. They are
  `NOT NULL`, and a new table for the same thing would split every reference to a worktree.
- While a page of a plain folder is used, the Core holds a watch on it, for at most 20 folders. On a host
  the next look at the project finds the repository.
- Two agents in one plain folder take turns. Worktrees, which let them work side by side, need Git.

## Alternatives considered

**`git init` when the project is added.** Every feature would work with no other change. It writes into a
folder of the person without a question, and sync tools, backups and a repository around it see it.

**A hidden repository in the data of Koda**, for checkpoints. It would cover commands and CLIs. It also
copies every file of the folder into the data directory, without an ignore file to say what is large or
secret. It can be added later without changing this decision.

**A separate kind of entity.** Each picker, each table and each reference would need both.
