# Vendor CLIs and plans that another program may use

Looked up on 2027-01-02 for [vendor terms](../../adr/0003-vendor-terms.md),
[ADR 0215](../../adr/0215-vendor-clis-by-one-table.md) and
[the CLI runtimes](../../spec/logic/L05-agent-runtimes.md). Sources are the vendors' own pages and
packages. Where a page could not be read, the row says so. Nobody signed in to anything: what needs
an account is in the [manual checklist](../../testing/manual-checklist.md#vendor-clis).

## Built in

Each of these has its logo, its install command, its sign-in and its models in Koda. The commands and
versions that Koda uses are in `resources/runtimes.json`.

| Program                          | Starts for another program | Signs in with         | Models come from                                  | May another client start it?                                                                                                                                                                                                                                                               |
| -------------------------------- | -------------------------- | --------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code (`claude`)           | its stream of JSON         | `claude auth login`   | the program                                       | Yes, the unmodified program with the person's own login ([ADR 0003](../../adr/0003-vendor-terms.md)). [Setup](https://code.claude.com/docs/en/setup.md)                                                                                                                                    |
| Codex (`codex`)                  | `codex app-server`         | `codex login`         | `model/list`                                      | Yes ([ADR 0003](../../adr/0003-vendor-terms.md)). [CLI](https://developers.openai.com/codex/cli.md)                                                                                                                                                                                        |
| GitHub Copilot (`copilot`)       | the Copilot SDK            | `copilot login`       | the SDK                                           | Yes, through the official SDK ([ADR 0003](../../adr/0003-vendor-terms.md))                                                                                                                                                                                                                 |
| Google Antigravity (`agy`)       | `agy acp`                  | `agy login`           | option `model` of the session, effort in `effort` | Yes, the unmodified program [over ACP](https://antigravity.google/docs/cli/acp) in the screen of another app. Its tokens outside of it, a proxy to its models and shared accounts are forbidden ([FAQ](https://antigravity.google/docs/faq), [terms](https://antigravity.google/terms) §6) |
| Grok Build (`grok`)              | `grok agent stdio`         | `grok login`          | option `model`                                    | Yes, "through the Agent Client Protocol (ACP) in other apps" ([overview](https://docs.x.ai/build/overview)). The page of the general terms answered 403                                                                                                                                    |
| Mistral Vibe (`vibe-acp`)        | `vibe-acp`                 | `vibe-acp --setup`    | option `model`, effort in `thinking`              | Yes, documented for editors and other clients ([ACP setup](https://raw.githubusercontent.com/mistralai/mistral-vibe/main/docs/acp-setup.md))                                                                                                                                               |
| Kimi Code (`kimi`)               | `kimi acp`                 | `kimi login`          | option `model`                                    | Yes ([ACP in other apps](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/ides.html))                                                                                                                                                                                                |
| Qwen Code (`qwen`)               | `qwen --acp`               | `qwen`, its dialog    | option `model`                                    | Yes, documented for [editors](https://qwenlm.github.io/qwen-code-docs/en/users/integration-zed/). The free sign-in ended on 2026-04-15, so the person sets up a provider in it                                                                                                             |
| MiniMax Code (`mcode`)           | `mcode acp --no-ptc`       | `mcode login`         | option `model`                                    | Yes ([MiniMax Code](https://platform.minimax.io/docs/m-plan/minimax-code))                                                                                                                                                                                                                 |
| OpenCode (`opencode`, version 2) | `opencode acp`             | `opencode auth login` | option `model`, effort in `effort`                | Yes, "other ACP clients use the same command" ([ACP](https://opencode.ai/docs/acp/))                                                                                                                                                                                                       |

None of the ACP programs reports the use of its plan over the protocol, so Koda shows the limits as
unknown.

### What the real programs did

Run in an empty home folder, first without an account and then with a fake model on loopback. The
answers of `initialize` and `session/new` are kept in `test/fixtures/vendor-cli.ts`.

| Program             | Mode it starts in                            | What Koda sets                                                           | Changes in the project                        | Commands |
| ------------------- | -------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------- | -------- |
| Antigravity 1.6.2   | `default`                                    | `default`, `plan`                                                        | asks, except in the system's temporary folder | asks     |
| Grok Build 1.0.122  | the saved one, which can be "always approve" | `yoloMode: false`, `autoMode: false`                                     | asks                                          | asks     |
| Mistral Vibe 3.2.10 | `accept-edits`                               | `ask`                                                                    | asks                                          | asks     |
| Kimi Code 2.12.0    | `default`; its `auto` asks for nothing       | `default`, `plan`                                                        | writes through Koda, which asks               | asks     |
| Qwen Code 0.36.0    | `auto`                                       | `default`, `plan`                                                        | asks                                          | asks     |
| MiniMax Code 0.9.4  | `permissionMode` `auto`                      | `permissionMode` `default`, `plan`, `--no-ptc`                           | **does not ask**                              | asks     |
| OpenCode 2.7.0      | `build`, which asks for nothing              | rules "ask for everything" in `OPENCODE_CONFIG_CONTENT`, `build`, `plan` | asks                                          | asks     |

MiniMax Code changes files in the project without a question in every mode that can change files. So
Koda does not offer "Ask" for it. What a person allowed in the settings of a program applies in Koda
too, and the notice before the first start says so.

## Plans with a key for other programs

| Plan                       | Address                                                                     | Koda             | Why                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kimi Code                  | `https://api.kimi.ai/coding/v1` (in China `https://api.kimi.com/coding/v1`) | preset "Kimi"    | The key may be used in [other coding agents](https://www.kimi.com/code/docs/en/third-party-tools/other-coding-agents.html). A client must not pretend to be another one; Koda sends its own name |
| MiniMax M Plan             | `https://api.minimax.io/v1`, keys start with `sk-cp-`                       | preset "MiniMax" | The key works with [other tools](https://platform.minimax.io/docs/m-plan/other-tools)                                                                                                            |
| Z.ai GLM Coding Plan       | `https://api.z.ai/api/coding/paas/v4`                                       | no preset        | Only "within officially supported tools" ([usage policy](https://docs.z.ai/devpack/usage-policy.md), [list](https://docs.z.ai/devpack/tool/others.md)). Koda is not on the list                  |
| Alibaba Coding Plan (Qwen) | —                                                                           | no preset        | Only in coding tools, not in "custom application backends" or automated calls. Koda runs automations                                                                                             |
| DeepSeek                   | `https://api.deepseek.com`                                                  | key, as before   | No plan and no official CLI                                                                                                                                                                      |

models.dev lists the price 0 for the models of both plans. It is not a price: the plan costs money. Koda
says "Price unknown" for them.

## Not built in

These speak ACP too. "Add ACP agent" fills in the command of those with a check mark.

| Program         | Command                          | Fills in | Why it is not built in                                                                                                                                                                                              |
| --------------- | -------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cursor          | `cursor-agent acp`               | ✓        | [Documented](https://cursor.com/docs/cli/acp). Its CLI is being merged into `grok`, so its name and its commands are about to change                                                                                |
| JetBrains Junie | `junie --acp=true`               | ✓        | [Documented](https://junie.jetbrains.com/docs/junie-cli-acp.html). How it asks was not measured                                                                                                                     |
| Augment Code    | `auggie --acp`                   | ✓        | [Documented](https://docs.augmentcode.com/cli/acp). How it asks was not measured                                                                                                                                    |
| Devin           | `devin acp`                      | ✓        | [Documented](https://docs.devin.ai/cli/acp). How it asks was not measured                                                                                                                                           |
| Goose           | `goose acp`                      | ✓        | Has no plan of its own; it uses keys of others                                                                                                                                                                      |
| Factory Droid   | `droid exec --output-format acp` | ✓        | [Documented](https://docs.factory.com/ide-integrations.md). It starts no session without an account, so how it asks could not be measured                                                                           |
| Amazon Kiro     | `kiro-cli acp`                   |          | It [speaks ACP](https://kiro.dev/docs/cli/acp/), but its [FAQ](https://kiro.dev/faq/) forbids "third-party automation harnesses" that go around its own screens. Koda runs automations. Amazon Q became Kiro        |
| Gemini CLI      | `gemini --acp`                   |          | The sign-in for people ended on 2026-06-18, and the [terms](https://geminicli.com/docs/resources/tos-privacy/) forbid its OAuth in other programs. With a Gemini key the "Google" provider does the same without it |

Cline, Kilo and Qoder are in the registry of ACP too. They were not read.

## The registry of ACP

`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` lists the agents with their
packages and arguments, under Apache-2.0
([registry](https://github.com/agentclientprotocol/registry),
[page](https://agentclientprotocol.com/get-started/registry)). Koda could read it. It does not, and there is
no copy of it in the repository. The registry does not say what decides if Koda may offer a program:
which mode asks before it acts, what the terms allow, and how a person signs in. ADR 0215 has the
reasons.
