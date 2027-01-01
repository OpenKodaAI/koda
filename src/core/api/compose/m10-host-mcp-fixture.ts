import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import { expect, onTestFinished } from 'vitest';
import { realClock } from '../../kernel';
import { call, done, type withHostAgent } from './m10-host-agent-fixture';
import { during } from './m10-host-cli-fixture';
import { POLL, turn } from './m4-fixture';

/** MCP servers on an SSH host, in the composed Core. Their programs are those of `hostInstallers`. */

export type There = Awaited<ReturnType<ReturnType<typeof withHostAgent>>>;
export interface Started {
  pid: number;
  args: string[];
  cwd: string;
  env: string[];
  key: string;
}
/** What this computer calls the home folder of a fake host, also of a Windows one. */
const here = (s: There) => s.home.replace(/^[Zz]:/, '').replaceAll('\\', '/');
const lines = (file: string) =>
  existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
export const started = (s: There) =>
  lines(join(here(s), 'mcp-log')).map((line) => JSON.parse(line) as Started);
export const installs = (s: There) => lines(join(here(s), 'install-log'));
const spaces = (s: There) => join(here(s), '.koda/n');
export const mcpOf = (s: There) => join(spaces(s), readdirSync(spaces(s))[0] ?? '', 'mcp');

/** PowerShell takes a while for each question. */
export const SLOW = { timeout: 90_000 };

/** A server that a person reviewed and turned on. */
export async function server(s: There, draft: Partial<McpServerDraft>, poll = POLL) {
  const { mcp } = s.t.client;
  const made = await during(
    s,
    mcp.createServer({
      ...{ name: 'studio', transport: 'stdio', scope: { kind: 'workspace' }, hostId: s.id },
      ...draft,
    }),
    poll,
  );
  const { id, configHash } = made.value;
  await mcp.consent({ id, configHash });
  const { value } = await during(s, mcp.previewTools({ id }), poll);
  await mcp.setEnabled({ id, enabled: true, toolsHash: value.toolsHash });
  return { id, configHash, tool: value.tools[0]?.exposedName ?? '', summary: made.value };
}
/** The clock of the desktop goes on, so the supervisor on the host hears from it. */
export function ticking(s: There) {
  let stop: () => void;
  const tick = () => {
    s.t.clock.advance(100);
    stop = realClock.setTimer(50, tick);
  };
  tick();
  onTestFinished(() => stop());
}
export async function uses(s: There, tool: string, hostId: string | null = s.id, poll = POLL) {
  await s.t.load([turn([call(tool, {})]), done]);
  const conversation = await s.t.client.conversations.create({
    ...{ kind: 'session', title: 'Use it', agentIds: [s.agent.id] },
    ...(hostId ? { hostId: s.id } : {}),
  } as Parameters<typeof s.t.client.conversations.create>[0]);
  const { runId } = await s.send(conversation.value.id, 'Look');
  if (!runId) throw new Error('nothing started');
  await expect
    .poll(() => {
      s.t.clock.advance(50);
      return s.run(runId);
    }, poll)
    .toMatchObject({ status: 'completed' });
  return s.calls(runId);
}

export async function logOf(s: There, serverId: string) {
  const frames = await s.t.client.mcp.logs({ serverId } as Parameters<
    typeof s.t.client.mcp.logs
  >[0]);
  for await (const frame of frames) if (frame.type === 'items') return frame.items;
  return [];
}
