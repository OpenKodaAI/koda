import type { Skill } from '@/domain';
import { ago, DAY, HOUR } from './time';

type SkillSeed = Pick<Skill, 'id' | 'name' | 'title' | 'description' | 'instructions'> &
  Partial<Skill>;

const skill = (seed: SkillSeed): Skill => ({
  files: [],
  tools: [],
  scope: 'global',
  source: 'custom',
  updatedAt: ago(3 * DAY),
  ...seed,
});

const own = (agentId: string, seed: SkillSeed): Skill =>
  skill({ ...seed, scope: 'agent', agentId, updatedAt: seed.updatedAt ?? ago(2 * DAY) });

/* ------------------------------------------------------------------------------------------------
 * Built-in: ship with Koda, read-only, on for every agent unless switched off.
 * ---------------------------------------------------------------------------------------------- */

const builtIn: Skill[] = [
  skill({
    id: 'sk-web-research',
    name: 'web-research',
    title: 'Web research',
    description:
      'Use when a question needs current facts from the web. Searches, reads the best sources and cites every claim.',
    source: 'built-in',
    updatedAt: ago(30 * DAY),
    instructions: `# Web research

1. Restate the question in one line and list what a good answer must contain.
2. Search with two or three different phrasings; prefer primary sources (docs, filings, changelogs).
3. Open at most eight pages. Skip pages without a date or an author.
4. Note each fact with its source URL and the date it was published.

## Answer
- Lead with the answer in one or two sentences.
- Then up to five bullets, each with a citation like [1].
- End with "Sources" as a numbered list.

## Rules
- Never cite a page you did not open.
- Say "I could not confirm" instead of guessing.`,
  }),
  skill({
    id: 'sk-summarize-document',
    name: 'summarize-document',
    title: 'Summarize a document',
    description:
      'Use when someone shares a long PDF, doc or transcript and wants the gist. Returns the five things that matter.',
    source: 'built-in',
    updatedAt: ago(30 * DAY),
    instructions: `# Summarize a document

Read the whole document before writing anything.

## Output
1. **In one line** — what the document is and who it is for.
2. **Five things that matter** — decisions, numbers, deadlines, risks, asks.
3. **What it does not say** — obvious gaps a reader should know about.

## Style
- Quote numbers exactly, with units.
- Keep page references: "(p. 12)".
- No more than 200 words unless asked.`,
  }),
];

/* ------------------------------------------------------------------------------------------------
 * The workspace library: written by the team, available to every agent.
 * ---------------------------------------------------------------------------------------------- */

const library: Skill[] = [
  skill({
    id: 'sk-release-notes',
    name: 'release-notes',
    title: 'Release notes',
    description:
      'Use when a version is tagged or someone asks what shipped. Turns merged pull requests into notes customers can read.',
    tools: ['github', 'linear'],
    files: [{ name: 'release-notes-template.md', sizeBytes: 3_400 }],
    updatedAt: ago(6 * HOUR),
    instructions: `# Release notes

Collect every pull request merged since the previous tag on \`main\`.

## Group
- **New** — features a customer can see.
- **Improved** — faster, clearer or easier than before.
- **Fixed** — bugs a customer could have hit.
- Leave out refactors, dependency bumps and internal tooling.

## Write each line
- Start with a verb in the past tense: "Added", "Fixed", "Made".
- Say what changed for the customer, not how it was built.
- Link the Linear issue when there is one.

## Finish
- Follow \`release-notes-template.md\` for the header and footer.
- Post the draft in #launch and wait for a 👍 before publishing.`,
  }),
  skill({
    id: 'sk-code-review-checklist',
    name: 'code-review-checklist',
    title: 'Code review checklist',
    description:
      'Use when reviewing a pull request. Walks the team checklist so nothing obvious slips through.',
    tools: ['github'],
    files: [{ name: 'review-guidelines.md', sizeBytes: 8_200 }],
    updatedAt: ago(1 * DAY),
    instructions: `# Code review checklist

Read the description first, then the diff file by file.

## Correctness
- Does the change do what the description says, and only that?
- Are edge cases handled: empty lists, nulls, time zones, retries?
- Is every new branch covered by a test?

## Safety
- No secrets, tokens or personal data in code or logs.
- Database migrations are reversible.
- User input is validated before it reaches a query or a shell.

## Clarity
- Names say what things are. Comments say why, not what.

## Reply
- Start with a one-line verdict: approve, approve with nits, or request changes.
- Mark blocking comments with **must** and the rest with **nit**.`,
  }),
  skill({
    id: 'sk-pr-description',
    name: 'pr-description',
    title: 'Pull request description',
    description:
      'Use when opening a pull request. Writes a summary, the risks and a test plan reviewers can follow.',
    tools: ['github'],
    updatedAt: ago(2 * DAY),
    instructions: `# Pull request description

## Title
Imperative and under 60 characters: "Add retry to webhook delivery".

## Body
**Why** — one or two sentences on the problem.

**What changed** — a short list, one line per meaningful change.

**Risk** — what could break and how we would notice.

**Test plan** — numbered steps a reviewer can run, with expected results.

## Before opening
- Link the issue (\`Closes ACME-123\`).
- Add screenshots for any visible change, before and after.
- Request review from the code owner of the largest file touched.`,
  }),
  skill({
    id: 'sk-bug-triage',
    name: 'bug-triage',
    title: 'Bug triage',
    description:
      'Use when a new bug report arrives. Reproduces it, sets severity and routes it to the right owner.',
    tools: ['linear', 'sentry', 'github'],
    updatedAt: ago(4 * DAY),
    instructions: `# Bug triage

## 1. Understand
- Restate the report in one sentence: who, what, where.
- Find matching errors in Sentry from the last 7 days.

## 2. Reproduce
- Try the steps on staging. Record the exact steps that work.
- If you cannot reproduce it, ask the reporter one specific question.

## 3. Classify
| Severity | Meaning |
| --- | --- |
| P0 | Data loss, payments or login broken for many users |
| P1 | A core flow broken with no workaround |
| P2 | Broken with a workaround |
| P3 | Cosmetic |

## 4. Route
- Label the area, assign the code owner, add it to the current cycle for P0–P1.
- Post P0s in #incidents right away.`,
  }),
  skill({
    id: 'sk-competitor-brief',
    name: 'competitor-brief',
    title: 'Competitor brief',
    description:
      'Use when asked how a competitor compares, or when a competitor ships something. One page, sourced.',
    tools: ['notion'],
    files: [{ name: 'competitor-list.csv', sizeBytes: 12_800 }],
    updatedAt: ago(5 * DAY),
    instructions: `# Competitor brief

Use \`competitor-list.csv\` for names, segments and known pricing pages.

## Sections
1. **What they launched** — one paragraph, with the date.
2. **Who it is for** — the segment and the job it does for them.
3. **How it compares** — a table: feature, them, us, source.
4. **Pricing** — current list prices and any change in the last 90 days.
5. **So what** — at most three implications for our roadmap.

## Rules
- Every cell in the table has a source.
- Separate facts from opinion; label opinion clearly.
- Save the brief in Notion under Research → Competitors.`,
  }),
  skill({
    id: 'sk-design-critique',
    name: 'design-critique',
    title: 'Design critique',
    description:
      'Use when someone shares a screen or a Figma link for feedback. Reviews hierarchy, spacing, contrast and copy.',
    tools: ['figma'],
    updatedAt: ago(3 * DAY),
    instructions: `# Design critique

Look at the whole screen for five seconds, then answer: what is the one thing it wants me to do?

## Check
- **Hierarchy** — one primary action; titles, secondary and meta text are distinct.
- **Spacing** — a consistent 4px grid; related things closer than unrelated things.
- **Contrast** — body text at least 4.5:1, in light and dark.
- **Copy** — short, sentence case, verbs on buttons.
- **States** — empty, loading, error and long content.

## Reply
- Start with what works (one line).
- Then at most five issues, most important first, each with a concrete fix.
- Attach an annotated frame when a fix is easier shown than told.`,
  }),
  skill({
    id: 'sk-incident-update',
    name: 'incident-update',
    title: 'Incident update',
    description:
      'Use during an incident to post status updates. Clear, calm, on a fixed cadence until it is resolved.',
    tools: ['slack', 'datadog'],
    updatedAt: ago(8 * DAY),
    instructions: `# Incident update

Post in #incidents every 30 minutes while the incident is open, even when nothing changed.

## Format
**Status:** Investigating · Identified · Monitoring · Resolved
**Impact:** who is affected and how, in plain words.
**What we know:** two or three bullets.
**Next update:** a time, e.g. 14:30 BRT.

## Rules
- No blame, no guesses about the cause until it is confirmed.
- Link the Datadog dashboard you are watching.
- When resolved, post a final summary and open the postmortem doc.`,
  }),
  skill({
    id: 'sk-weekly-summary',
    name: 'weekly-summary',
    title: 'Weekly summary',
    description:
      'Use on Fridays or when asked how the week went. Done, doing, blocked and next, in five lines.',
    tools: ['linear', 'slack'],
    updatedAt: ago(1 * DAY),
    instructions: `# Weekly summary

Look at tasks closed, opened and blocked since Monday 00:00.

## Five lines
1. **Done** — the two or three results that matter most.
2. **Doing** — what is in progress and when it should land.
3. **Blocked** — what is stuck, on whom, since when.
4. **Next** — the top priority for next week.
5. **Numbers** — one metric that moved, with last week's value.

## Style
- No more than 120 words.
- Name people, not teams.
- Post in #team on Friday at 16:00.`,
  }),
];

/* ------------------------------------------------------------------------------------------------
 * Agent skills: written for one agent's job.
 * ---------------------------------------------------------------------------------------------- */

const agentSkills: Skill[] = [
  own('nova', {
    id: 'sk-nova-launch-checklist',
    name: 'launch-checklist',
    title: 'Launch checklist',
    description:
      'Use in the week before a launch. Walks the Acme launch checklist and flags items without an owner.',
    tools: ['linear', 'slack'],
    files: [{ name: 'launch-checklist.md', sizeBytes: 5_600 }],
    updatedAt: ago(2 * HOUR),
    instructions: `# Launch checklist

Open \`launch-checklist.md\` and go through it top to bottom.

- For each item, find the Linear task and its owner.
- Items without an owner: list them and ask Maya who should take them.
- Items due before the freeze (Thursday 18:00) and not started: flag as at risk.

Post the result in #launch as three lists: on track, at risk, no owner.`,
  }),
  own('nova', {
    id: 'sk-nova-plan-and-delegate',
    name: 'plan-and-delegate',
    title: 'Plan and delegate',
    description:
      'Use when a request is bigger than one task. Splits it into tasks and assigns each to the best agent.',
    tools: ['linear'],
    instructions: `# Plan and delegate

1. Write the goal in one sentence and confirm it if it is ambiguous.
2. Split it into tasks of at most a day each.
3. Assign by role: Rune builds, Juno reviews, Echo researches, Pixel designs, Sage writes docs.
4. Set dependencies so nobody starts before their input is ready.
5. Reply with the plan as a numbered list and the expected finish date.`,
  }),
  own('rune', {
    id: 'sk-rune-acme-deploy',
    name: 'acme-deploy',
    title: 'Acme staging deploy',
    description: 'Use before deploying to staging. Runs the Acme deploy checklist step by step.',
    tools: ['github', 'vercel'],
    instructions: `# Acme staging deploy

1. Make sure \`main\` is green in CI.
2. Run \`pnpm db:migrate --dry-run\` and read the plan.
3. Deploy with \`pnpm deploy:staging\`.
4. Smoke test: sign in, add to cart, check out with the test card.
5. Post the preview URL and the result in #eng.`,
  }),
  own('rune', {
    id: 'sk-rune-refactor-safely',
    name: 'refactor-safely',
    title: 'Refactor safely',
    description:
      'Use when changing structure without changing behaviour. Refactors behind passing tests, one step at a time.',
    instructions: `# Refactor safely

- Run the tests first. If they fail, stop and report.
- Change one thing per commit; run the tests after each.
- Never mix a refactor with a behaviour change in the same pull request.
- Keep public names stable unless the task says otherwise.`,
  }),
  own('echo', {
    id: 'sk-echo-compare-table',
    name: 'compare-table',
    title: 'Comparison table',
    description:
      'Use when asked to compare products, vendors or options. Builds a table with a source per cell.',
    instructions: `# Comparison table

- Columns: the options. Rows: the criteria the person cares about (ask if unclear).
- Every cell has a short value and a footnote with its source.
- Add a last row "Best for" with one line per option.
- Mark anything older than six months as possibly outdated.`,
  }),
  own('juno', {
    id: 'sk-juno-security-review',
    name: 'security-review',
    title: 'Security review',
    description:
      'Use on pull requests that touch auth, payments or user data. Looks for injection, secrets and access mistakes.',
    tools: ['github'],
    instructions: `# Security review

Check the diff for:
- Queries or shell commands built from user input.
- Secrets, tokens or keys in code, config or tests.
- Endpoints without an auth check, or with a check that trusts the client.
- Personal data written to logs.

Report each finding with the file, the line, the risk and a suggested fix.`,
  }),
  own('juno', {
    id: 'sk-juno-explain-diff',
    name: 'explain-diff',
    title: 'Explain a diff',
    description:
      'Use when a large diff needs a walkthrough. Explains it file by file in plain words.',
    tools: ['github'],
    instructions: `# Explain a diff

- Start with the big picture in two sentences.
- Then one short paragraph per file, in the order a reader should read them.
- Point out anything surprising or risky.`,
  }),
  own('pixel', {
    id: 'sk-pixel-ux-copy',
    name: 'ux-copy',
    title: 'UX copy',
    description:
      'Use when writing or reviewing interface text. Short, clear, sentence case, consistent with the glossary.',
    files: [{ name: 'acme-glossary.md', sizeBytes: 4_100 }],
    instructions: `# UX copy

- Sentence case everywhere. Verbs on buttons: "Save", "Invite people".
- One idea per sentence. Cut words that do not change the meaning.
- Errors say what happened and what to do next.
- Use the terms in \`acme-glossary.md\`; never invent a synonym.`,
  }),
  own('sage', {
    id: 'sk-sage-docs-lint',
    name: 'docs-lint',
    title: 'Docs lint',
    description:
      'Use weekly or after a release. Finds broken links, outdated commands and screenshots in the docs.',
    tools: ['github'],
    instructions: `# Docs lint

- Check every link; list the broken ones with the page they are on.
- Run every shell command in a code block against the latest release.
- Flag screenshots older than the last two releases.
- Open one pull request with the fixes you are sure about; list the rest.`,
  }),
  own('bolt', {
    id: 'sk-bolt-read-logs',
    name: 'read-logs',
    title: 'Read CI logs',
    description:
      'Use when a CI job fails. Finds the first real error in a long log, not the noise after it.',
    tools: ['github'],
    instructions: `# Read CI logs

- Search from the top for the first line with "error", "failed" or a non-zero exit code.
- Ignore warnings and the cascade of failures after the first one.
- Reply with the step, the error line and the three lines above it.`,
  }),
  own('bolt', {
    id: 'sk-bolt-retry-flaky',
    name: 'retry-flaky',
    title: 'Retry flaky jobs',
    description:
      'Use when a job fails with a known flake. Retries once; if it fails again, reports it.',
    tools: ['github', 'slack'],
    files: [{ name: 'known-flakes.json', sizeBytes: 1_900 }],
    instructions: `# Retry flaky jobs

- Match the failure against \`known-flakes.json\`.
- On a match, retry the job once and say so in the PR.
- If it fails again, stop retrying and post in #ci with the log excerpt.`,
  }),
];

/** Built-in skills first, then the library, then each agent's own. */
export const skills: Skill[] = [...builtIn, ...library, ...agentSkills];

/** One agent's own skills, for the agent fixtures. */
export const skillsOf = (agentId: string): Skill[] =>
  agentSkills.filter((item) => item.agentId === agentId);
