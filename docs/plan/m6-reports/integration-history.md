# M6 integration checks

The coordinator ran `CI=1 pnpm check` serially before each merge commit. The table matches the checked Git tree and both parents to each commit. All listed commands exited with status 0. Skipped tests are excluded from the pass count. Separate Linux fixture and packaged application checks are reported independently.

| Merge          | Topic tip      | Checked tree   | Scope                                                       | Passed | Skipped | Seconds |
| -------------- | -------------- | -------------- | ----------------------------------------------------------- | -----: | ------: | ------: |
| `c89d153edb63` | `4dd2dda8934d` | `d36052627fc8` | the worktree and runtime delivery plan                      |   6999 |      31 |   325.5 |
| `70d362ad29c9` | `4e806cebc717` | `9fbd7e4cdc79` | project Git and the shared command policy                   |   7156 |      31 |   350.3 |
| `30545d3bbec0` | `003b57e15426` | `a2e46237520d` | projects and worktree sessions                              |   7227 |      33 |   385.8 |
| `9d6246850d77` | `4e0a39b21372` | `3f83fd2e25b8` | PTY hosts and session streams                               |   7265 |      34 |   353.8 |
| `f8151b42094f` | `82167022a61d` | `a078d4e6c866` | CLI adapters and protocol streams                           |   7309 |      34 |   365.6 |
| `d13634a59fea` | `faf13c7ea192` | `b291e948bad3` | the CLI enforcement and consent matrix                      |   7350 |      34 |   310.7 |
| `edf9a4cdc145` | `662a6561d1f3` | `b8c57161aa0a` | discovery and guarded CLI installation                      |   7385 |      34 |   375.6 |
| `0b42aa5ccf28` | `9333082d493f` | `9143b232deb1` | worktree-bound Git operations and approvals                 |   7446 |      34 |   376.3 |
| `a36fc99eccd5` | `f26bc9daa49c` | `ff0f17cd139e` | project-scoped reviews, pipelines and issues                |   7477 |      34 |   375.9 |
| `d8bd326875c1` | `7475860614b3` | `a56fc2a99964` | guarded PostgreSQL queries and review                       |   7548 |      35 |   294.1 |
| `2fe1508d4e05` | `73adb73742ef` | `c7b1c4a9b288` | approved account-scoped native actions                      |   7630 |      35 |   556.2 |
| `a7302c2ac515` | `ae9c3265036e` | `8992521f88dc` | permission checks for active runtime sessions               |   7735 |      36 |   526.3 |
| `4483123a84d9` | `338ee0519cba` | `f1686401ad52` | CLI sessions, handoff and recovery                          |   7808 |      36 |   700.6 |
| `288e4c48746c` | `3c207e21483d` | `5cb79d1ef901` | CLI workspace leases, attachment checks and skill sync      |   7865 |      36 |   475.3 |
| `aac2109926e8` | `c89147cba656` | `98b3a4b7ff4c` | runtime helpers and verify packaged entry points            |   7882 |      36 |     562 |
| `5a5180c5c371` | `f7cd448e058b` | `e3a9ca05dfa3` | role selection, runtime accounting and memory resumption    |   7915 |      36 |   740.8 |
| `f2b12518ab9e` | `d7c0afae23c1` | `f22ffe02d54c` | fallback consent and rate limits for the active CLI account |   7951 |      36 |     672 |
| `42f8d51d09f5` | `ab1e78bbbdb2` | `bb2b5261ddd7` | the code and runtime contract scenarios                     |   8035 |      38 |   493.7 |
| `e5b322551f3e` | `2bc596950a05` | `ba571a265a25` | connect project, review and terminal views                  |   8087 |      38 |   524.2 |
| `ef809419bf92` | `78a33864b79e` | `04ccbb37dba5` | Windows file handling and recovery checks                   |   8123 |      38 |   595.2 |
| `c64d60bf8493` | `5e09936122e1` | `c32e336b8693` | review delivery to the selected coding session              |   8151 |      38 |   492.4 |
| `cc3b2a065fed` | `faaa3ccda2b7` | `8dc6a978c3da` | installation, switching and consent                         |   8194 |      38 |   489.6 |
| `7a202a619913` | `0a2e65217b42` | `2fcb59760cb2` | secure forms and PostgreSQL controls                        |   8242 |      38 |   510.9 |
| `b42e6f4a79ed` | `ae962a3876c1` | `5d23bbb8a35f` | agent forge grants, approvals and reconciliation            |   8291 |      38 |   541.1 |
| `9d5f0811c300` | `72a231659402` | `73059304c299` | one-use deployment forms, GitLab push and file ownership    |   8357 |      38 |   519.3 |
| `ac97af290683` | `4ba2f2322eb8` | `a0ff67a5d93b` | device grants and host session recovery                     |   8424 |      39 |   529.5 |
| `b53b13bc4205` | `96fcb593c794` | `fcb55b7f518a` | bounded project reads and exact change totals               |   8444 |      43 |   557.8 |
| `44af78a30c60` | `7d3e704ab223` | `d343350822e6` | streamed Git patches and guarded diff reads                 |   8478 |      46 |   589.8 |
| `3d5ff4515a0a` | `47d1fcb66508` | `f6840a825a87` | live terminal reload and listener lifetime checks           |   8478 |      46 |   591.8 |
| `18d67cfea5ed` | `27ca99ad8a77` | `727af40e49e7` | remote policy caps and atomic host admission                |   8513 |      46 |   736.5 |
| `607f634a2858` | `d2392c752799` | `a282e7a9cf93` | supervised POSIX command streams                            |   8548 |      46 |   741.1 |
| `6a370947497d` | `ac515667f6cf` | `2c52966a6de0` | bind forwarded CLI requests to the reviewed host transport  |   8581 |      46 |   724.8 |
| `c782923eebfb` | `6fc1216a1d0d` | `568d4e56d9f5` | reviewed CLI sign-in for registered hosts                   |   8608 |      46 |   580.1 |
| `7b439cd41289` | `74985ee747a8` | `88d500c3104c` | ACP and Grok process tests through composition              |   8620 |      46 |   583.7 |
| `d211c18a78ea` | `47760f931c7d` | `04829d4bfd65` | Codex session recovery and revocation                       |   8641 |      48 |   631.4 |
| `29248957111a` | `fff9f4225000` | `06d47951dc2c` | preserve files and checkout ownership during rewind         |   8658 |      48 |   571.0 |
| `eb26b15fecfe` | `0183b8c9a5b0` | `c86860388209` | preserve terminal buffers and process lifetime on restart   |   8674 |      48 |   574.3 |
| `d1b5446cd6be` | `6b81014533ba` | `9b1a17a55822` | recover missed filesystem notifications for CLI skills      |   8677 |      48 |   566.1 |
| `5cfa2a5a6c88` | `97683996dbc8` | `064add58b806` | reconcile login, ACP features and Windows launch paths      |   8707 |      48 |   566.3 |
| `2c0aaa52f8d4` | `7257912baa25` | `296f556778b4` | use per-agent file leases and guarded CLI handoffs          |   8723 |      48 |   574.0 |
| `3977dbc65e2f` | `763b8d57dc6c` | `d4f947bdd8fb` | notify open project views of session and check changes      |   8726 |      48 |   570.5 |
| `39355ab4f74f` | `de1c9d3be824` | `dbd5f068f110` | align retention and activity with the current project       |   8747 |      48 |   615.0 |
| `6a225eee03de` | `dc95eed9ff02` | `57597f027c9a` | verify selected reviews, pipeline attempts and delivery     |   8781 |      48 |   633.4 |
| `c7ffedbc8910` | `2807869cffc5` | `9856062fc803` | keep current session and code controls in sync              |   8823 |      48 |  1048.9 |
