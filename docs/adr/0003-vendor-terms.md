# ADR 0003 — Subscription access and vendor terms

Date: 2026-12-10 · Status: accepted · Review: at the start of M6 and whenever a vendor changes terms

Koda lets people use the plans they already pay for. It does this only through each vendor's own
supported entry point. Sources and dates are in `docs/research/2026-12-tech-stack.md` §2, and for the
rows of 2027 in `docs/research/runtimes/vendor-clis.md`.

| Vendor                                               | What their terms allow (as read on 2026-12-10)                                                                                                                                                                                     | What Koda does                                                                                                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic (Claude Pro/Max)                           | A user may sign in to the unmodified Claude Code binary with their own subscription. Third parties may not offer Claude.ai login, route requests through subscription credentials, or collect, store or intermediate those tokens. | Drives the user's installed official `claude` binary. Never reads its tokens, never performs Anthropic OAuth, never calls usage endpoints with its credentials. |
| OpenAI (ChatGPT plans)                               | "Sign in with ChatGPT" documents a path for open-source, locally hosted apps; pooling usage is prohibited.                                                                                                                         | Runs `codex app-server`, which owns the login. A native Sign in with ChatGPT client is a later, separate decision.                                              |
| Google (Antigravity)                                 | Read again on 2027-01-02: the unmodified Antigravity CLI may run over ACP in the screen of another app. Its OAuth tokens outside of it, a raw proxy to its models and shared accounts are forbidden.                               | Runs the person's own `agy acp`; the CLI owns the login.                                                                                                        |
| Google (Gemini CLI)                                  | Its terms treat access through its OAuth by other programs as a violation. Its sign-in for people ended on 2026-06-18.                                                                                                             | No Gemini CLI with a Google sign-in. The Gemini API works with a key.                                                                                           |
| GitHub (Copilot)                                     | The Copilot SDK supports OAuth/device flow billed to the user's plan.                                                                                                                                                              | Uses the official SDK.                                                                                                                                          |
| xAI (Grok Build)                                     | Read again on 2027-01-02: documented for use "through the Agent Client Protocol (ACP) in other apps". The page of the general terms could not be read.                                                                             | Spawns the CLI over ACP; the CLI owns the login.                                                                                                                |
| Mistral, Moonshot AI (Kimi), Qwen, MiniMax, OpenCode | Read on 2027-01-02: each documents its CLI over ACP for other clients. Kimi and MiniMax also give a key of the plan for other tools; Z.ai and Alibaba limit theirs to named tools.                                                 | Spawns the CLI over ACP; the CLI owns the login. A preset for the keys of Kimi and MiniMax, none for Z.ai and Alibaba.                                          |

## Rules

1. Koda never stores, copies, refreshes or forwards a credential that belongs to a vendor CLI.
2. Every subscription runtime is behind its own feature flag, off by default, and is enabled only
   after the user accepts a plain disclosure of what it does and whose terms apply.
3. The `runtimes.json` of each release can disable a runtime when a vendor changes its terms.
4. API-key access must always work on its own; no feature may depend on a subscription runtime.
5. Usage shown for a subscription comes only from what the CLI itself reports; otherwise it is
   shown as unknown.
