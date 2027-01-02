import * as z from 'zod';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { AGENT_CLI_KINDS, agentCli, isAgentCli } from '@koda/contracts/providers/agent-clis';
import raw from '../../../../resources/runtimes.json';
import type { ExternalKind } from '../ports';

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
/** Only the ways that the vendors document. The person reads the line and presses Enter. */
const installLine = z
  .string()
  .regex(
    /^(?:npm install -g [\w/@.-]+|uv tool install [\w .-]+|curl -\w+ https:\/\/[\w/.-]+ \| (?:ba)?sh|powershell -ExecutionPolicy ByPass -c "irm https:\/\/[\w/.-]+ \| iex")$/,
  );
/** How a session starts so that the program asks before it acts, as measured (L05 §5.7, R5912). */
const session = z.strictObject({
  /** The mode of the program for each mode of Koda. A mode that is not here is not offered. */
  modes: z
    .strictObject({
      ask: z.string().optional(),
      'auto-edit': z.string(),
      plan: z.string(),
      'full-access': z.string(),
    })
    .optional(),
  /** More options of the session that decide whether the program asks. */
  options: z.record(z.string(), z.string()).default({}),
  /** `_meta` of `session/new` and `session/load`. */
  meta: z.record(z.string(), z.boolean()).optional(),
  /** Variables of the process. Each value is sent as JSON. */
  env: z.record(z.string(), z.json()).default({}),
});
const record = z.strictObject({
  copilotTransport: z.literal('tcp').optional(),
  binary: z.string().nullable(),
  minVersion: version.nullable(),
  maxTestedVersion: version.nullable(),
  blocked: z.boolean(),
  disclosureVersion: z.int().positive(),
  bridgeTokenVia: z.enum(['file', 'env']),
  mediation: z.enum(['none', 'http-hook', 'helper', 'acp', 'handler']),
  kodaSandbox: z.array(z.string()),
  oneShot: z.boolean(),
  fullAccessAckVersion: z.int().positive(),
  installCommand: z.record(z.string(), installLine),
  isolatedHome: z.enum(['verified', 'unverified']),
  steer: z.boolean(),
  reportsUsage: z.boolean(),
  args: z.array(z.string()),
  /** What the program is started with to sign in. Null when Koda cannot start that. */
  login: z.array(z.string()).nullable(),
  deviceCommand: z.literal('codex login --device-auth').optional(),
  /** Google allows its plan only in this program of its own (L05 §5.11). */
  googleSignIn: z.literal(true).optional(),
  session: session.optional(),
});
export const keys = [...AGENT_CLI_KINDS, 'acp'] as const;
export const builtins = AGENT_CLI_KINDS;
export const registry = z.record(z.enum(keys), record).parse(raw);
export type Entry = z.infer<typeof record>;
export type SessionRules = z.infer<typeof session>;

export function family(kind: InstallKind): (typeof keys)[number] {
  return isAgentCli(kind) ? kind : 'acp';
}
export function runtime(kind: InstallKind): ExternalKind {
  return agentCli(kind).runtime;
}
export function setting(kind: InstallKind) {
  return agentCli(kind).flag;
}
/** What the session of this program can be held to. Without a table every mode is one. */
export function offered(entry: Entry, mode: PermissionMode) {
  return !entry.session?.modes || entry.session.modes[mode] !== undefined;
}
export function compare(a: string, b: string) {
  const v = b.split('.').map(Number);
  return (
    a
      .split('.')
      .map((n, i) => Number(n) - (v[i] ?? 0))
      .find((n) => n !== 0) ?? 0
  );
}
