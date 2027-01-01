import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { onlyFakes as fakeClis } from '../../../../test/fixtures/m10-host-cli';
import { programOf, type withHostAgent } from './m10-host-agent-fixture';
import { POLL } from './m4-fixture';

/** An SSH host with a `claude` and a `codex` of its own, in the composed Core (L28 S18). */

type There = Awaited<ReturnType<ReturnType<typeof withHostAgent>>>;

export interface CliEntry {
  kind: 'claude' | 'codex';
  pid: number;
  start?: string[];
  env?: string[];
  config?: { koda?: { command: string; args: string[] } };
  settings?: { hooks?: unknown };
  session?: string;
  mode?: string;
  cwd?: string;
  turn?: string;
  thread?: { config: { mcp_servers: Record<string, unknown> }; approvalPolicy: string };
}

export const onlyFakes = (home: string) =>
  fakeClis(home, (name, script) => programOf(home, name, script));
export function cliLog(home: string): CliEntry[] {
  const file = join(home, 'cli-log');
  return existsSync(file) ? entriesOf(readFileSync(file, 'utf8')) : [];
}
export const entriesOf = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CliEntry);
/** Something that a host does while the clock of the desktop goes on in small steps. */
export async function during<T>(
  s: Pick<There, 't'>,
  work: Promise<T>,
  poll: { timeout: number } = POLL,
): Promise<T> {
  let over = false;
  const done = work.finally(() => (over = true));
  done.catch(() => undefined);
  await expect
    .poll(() => {
      if (!over) s.t.clock.advance(50);
      return over;
    }, poll)
    .toBe(true);
  return done;
}

const CLIS = {
  'claude-cli': { brand: 'anthropic', slug: 'sonnet', config: '.claude' },
  codex: { brand: 'openai', slug: 'codex-fixture', config: '.codex' },
  copilot: { brand: 'copilot', slug: 'copilot-fixture', config: '.copilot' },
} as const;

/** An agent of one of the CLIs, whose sessions on the host use the login of its user there. */
export async function cliAgent(
  s: There,
  kind: keyof typeof CLIS,
  mode: 'ask' | 'plan' | 'full-access' = 'ask',
  /** Writes the login of the user there. A folder of this computer is the host by default. */
  signedIn: (folder: string) => void | Promise<void> = (folder) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'signed-in'), '');
  },
  /** A login of its own for this agent, beside the one of the user there. */
  isolated = false,
) {
  const { client } = s.t;
  const { brand, slug, config } = CLIS[kind];
  if (!isolated) await signedIn(join(s.home, config));
  await during(s, client.runtimes.detect({ kind, hostId: s.id }));
  await client.runtimes.setFlag({ kind, enabled: true, disclosureVersion: 1 });
  const { value } = await during(
    s,
    client.runtimes.addLogin({ runtime: kind, hostId: s.id, isolated }),
  );
  if (isolated) {
    const own = s.t.db.prepare('select config_dir from provider_credentials where id = ?').pluck();
    await signedIn(String(own.get(value.credentialId)));
    await during(s, client.providers.test({ credentialId: value.credentialId }));
  }
  const p = (await client.providers.list({})).find((row) => row.brand === brand);
  if (!p) throw new Error(`No connection of ${brand}`);
  // Nobody is signed in on this computer. The models of the connection come from the host then.
  await client.providers.setDefaultCredential({
    connectionId: p.id,
    credentialId: value.credentialId,
  });
  await during(s, client.providers.syncModels({ connectionId: p.id }));
  await expect
    .poll(async () => {
      s.t.clock.advance(50);
      return (await client.providers.models({ connectionId: p.id })).map((row) => row.slug);
    }, POLL)
    .toContain(slug);
  const model = (await client.providers.models({ connectionId: p.id })).find(
    (row) => row.slug === slug,
  );
  if (!model) throw new Error(`No model ${slug}`);
  if (!model.enabled) await client.providers.setModelEnabled({ modelId: model.id, enabled: true });
  const form = tableForm(p.id, {
    name: kind === 'codex' ? 'Codex' : 'Runtime',
    modelId: model.id,
    permissions: {
      mode,
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    },
  });
  const agentId = (await client.agents.create({ form })).value.id;
  const session = async () =>
    (
      await client.conversations.create({
        kind: 'session',
        title: 'Work there',
        agentIds: [agentId],
        hostId: s.id,
      })
    ).value.id;
  return { credentialId: value.credentialId, agentId, session, form };
}

/** Lets the clock go on in small steps until the run is `wanted`. */
export const runs = (s: There, runId: string, wanted: object) =>
  expect
    .poll(() => {
      s.t.clock.advance(50);
      return s.t.db
        .prepare('select status, hold_reason, error_code from runs where id = ?')
        .get(runId);
    }, POLL)
    .toMatchObject(wanted);
/** What the CLI answered in this run, each answer on a line. */
export const said = (s: There, runId: string) =>
  s.t.db
    .prepare(
      `select group_concat(text, char(10)) from messages where run_id = ? and author_kind = 'agent'`,
    )
    .pluck()
    .get(runId) as string | null;
/** The notices for the person in this run. */
export const notices = (s: There, runId: string) =>
  s.t.db
    .prepare(
      `select json_extract(notice, '$.key') from messages where run_id = ? and notice is not null`,
    )
    .pluck()
    .all(runId) as string[];
/** Answers the question of this run that a person has to decide next. */
export async function answers(s: There, runId: string, answer: 'allow-once' | 'deny') {
  const { approvals } = s.t.client;
  let id: `apr_${string}` | undefined;
  await expect
    .poll(async () => {
      s.t.clock.advance(50);
      id = (await approvals.list({ state: 'pending' })).items.find((a) => a.runId === runId)?.id;
      return id;
    }, POLL)
    .toBeTruthy();
  if (id) await approvals.answer({ approvalId: id, answer });
}

export const steps = (...todo: object[]) => `Please.\nDO ${JSON.stringify(todo)}`;
/** A question to the person stands in the text of the message before the answer. */
export const answer = (s: There, runId: string) =>
  JSON.parse(/\[.*\]$/.exec(said(s, runId) ?? '')?.[0] ?? 'null') as unknown[];
export async function turn(s: There, conversation: `cnv_${string}`, text: string) {
  const { runId } = await s.send(conversation, text);
  if (!runId) throw new Error('nothing started');
  return runId;
}
export const started = (home: string) => {
  const entry = cliLog(home).find(({ start }) => start && start[0] !== 'login');
  if (!entry) throw new Error('no CLI started');
  return entry;
};
/** The arguments of its MCP entry, where the way to the desktop stands. */
export const hook = ({ config, thread }: CliEntry) =>
  config?.koda ?? (thread?.config.mcp_servers['koda'] as { command: string; args: string[] });

/** Whether a process of the fake host, which is one of this computer, still runs. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
