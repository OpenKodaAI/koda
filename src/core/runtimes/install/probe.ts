import type { CopilotClient as CopilotClientType } from '@microsoft/copilot-sdk';
import * as z from 'zod';
import { EFFORT_LEVELS, EffortLevelSchema } from '@koda/contracts/entities/common';
import type { ExternalKind } from '../ports';
import { acpSelects } from '../acp-options';
import { KodaError } from '../../kernel';
import type { Command, ProbeResult, RuntimeModel } from './ports';
import { isGoogle, type ProbeProcesses } from './process';

const slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,199}$/);
/** An ACP agent makes its own ids, such as `coder(openai)` or `MiniMax-M3#thinking` (R5914). */
const acpSlug = z.string().regex(/^[^\s\p{C}]{1,200}$/u);
const shownName = z
  .string()
  .trim()
  .regex(/^[^\p{C}]{1,120}$/u);
const identity = z
  .string()
  .regex(/^[\w@.+-]{1,128}$/)
  .nullish();
const signedOut = { signedIn: false, models: 0, listing: [] };
function model(id: string, levels: unknown[] = [], preferred?: unknown): RuntimeModel {
  const efforts = EFFORT_LEVELS.filter((level) => levels.includes(level));
  const value = EffortLevelSchema.safeParse(preferred);
  return {
    slug: id,
    efforts,
    defaultEffort:
      value.success && efforts.includes(value.data) ? value.data : (efforts[0] ?? null),
  };
}
function ok(listing: RuntimeModel[], account?: string | null, plan?: string | null): ProbeResult {
  return {
    signedIn: true,
    ...(account ? { account } : {}),
    ...(plan ? { plan } : {}),
    models: listing.length,
    listing,
  };
}
export function codexProbe([init, status, models]: unknown[]) {
  z.object({ userAgent: z.string() }).parse(init);
  const { account } = z
    .object({
      account: z.object({ type: z.string(), email: identity, planType: identity }).nullable(),
    })
    .parse(status);
  if (!account || !['chatgpt', 'chatgptAuthTokens'].includes(account.type)) return signedOut;
  const data = z
    .object({
      data: z
        .array(
          z.object({
            id: slug,
            model: slug.optional(),
            hidden: z.boolean().optional(),
            supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })),
            defaultReasoningEffort: z.string().optional(),
          }),
        )
        .max(2000),
    })
    .parse(models).data;
  return ok(
    data
      .filter((m) => !m.hidden)
      .map((m) =>
        model(
          m.model ?? m.id,
          m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
          m.defaultReasoningEffort,
        ),
      ),
    account.email,
    account.planType,
  );
}
export function acpProbe([init, session]: unknown[], keyed: boolean, googleSignIn = false) {
  const { authMethods, agentCapabilities } = z
    .object({
      protocolVersion: z.literal(1),
      agentCapabilities: z.object({ loadSession: z.boolean().optional() }).optional(),
      authMethods: z
        .array(
          z.object({
            id: z.string(),
            name: z.string().optional(),
            type: z.string().optional(),
            env: z.unknown().optional(),
            args: z.array(z.string()).optional(),
          }),
        )
        .default([]),
    })
    .parse(init);
  const allowed = keyed || googleSignIn;
  if (!allowed && authMethods.some(isGoogle)) throw new KodaError('runtime.blocked_by_policy');
  const method = authMethods.find((a) => a.type === 'terminal' && !isGoogle(a));
  const terminal =
    method &&
    z.strictObject({}).optional().safeParse(method.env).success &&
    (method.args ?? []).length <= 4 &&
    (method.args ?? []).every((arg) =>
      /^(?:--)?(?:auth|login|sign-in|signin|device-auth)$/.test(arg),
    )
      ? { terminalArgs: method.args ?? [] }
      : {};
  if (!session) return { ...signedOut, ...terminal };
  return {
    ...terminal,
    resume: agentCapabilities?.loadSession === true,
    ...ok(acpListing(session)),
  };
}
function acpListing(session: unknown) {
  const response = z
    .object({
      sessionId: z.string().min(1),
      models: z
        .object({
          availableModels: z
            .array(z.object({ modelId: z.string(), name: z.string().optional() }))
            .max(2000),
        })
        .optional(),
      configOptions: z.array(z.unknown()).nullish(),
    })
    .parse(session);
  const selects = acpSelects(response.configOptions);
  const level = selects.get('thought_level');
  const names =
    selects.get('model')?.names ??
    new Map(response.models?.availableModels.map((m) => [m.modelId, m.name]));
  return [...names].map(([id, raw]) => {
    const name = shownName.safeParse(raw).data;
    return {
      ...model(acpSlug.parse(id), level?.values, level?.currentValue),
      ...(name && name !== id ? { name } : {}),
    };
  });
}
async function copilot(p: ProbeProcesses, cmd: Command) {
  const { CopilotClient, RuntimeConnection } = await import('@microsoft/copilot-sdk');
  const connectionToken = p.uuid();
  let release: (() => Promise<void>) | undefined;
  let result: ProbeResult | undefined;
  try {
    await p.run(
      {
        ...cmd,
        argv: [...cmd.argv, '--headless', '--no-auto-update'],
        env: { ...cmd.env, COPILOT_CONNECTION_TOKEN: connectionToken },
        runtimeEnvKeys: ['COPILOT_CONNECTION_TOKEN'],
      },
      (line) => {
        const value = /\blistening on port (\d+)\s*$/i.exec(line)?.[1];
        if (!value) return false;
        const port = z.coerce.number().int().positive().max(65535).parse(value);
        return (async () => {
          const lent = await p.reach?.(port);
          release = lent?.close;
          const sdk = new CopilotClient({
            mode: 'coding-agent',
            runtime: RuntimeConnection.forTcp('127.0.0.1', lent?.port ?? port, { connectionToken }),
          });
          release = async () => {
            await sdk.forceStop();
            await lent?.close();
          };
          result = await readCopilot(sdk);
        })();
      },
    );
    if (!result) throw new KodaError('runtime.protocol_error');
    return result;
  } finally {
    await release?.();
  }
}
async function readCopilot(sdk: CopilotClientType) {
  await sdk.start();
  await sdk.ping();
  const result = z
    .object({ isAuthenticated: z.boolean(), login: identity })
    .parse(await sdk.getAuthStatus());
  if (!result.isAuthenticated) return signedOut;
  const list = z
    .array(
      z.object({
        id: slug,
        supportedReasoningEfforts: z.array(z.string()).optional(),
        defaultReasoningEffort: z.string().optional(),
      }),
    )
    .max(2000)
    .parse(await sdk.listModels());
  return ok(
    list.map((m) => model(m.id, m.supportedReasoningEfforts, m.defaultReasoningEffort)),
    result.login,
  );
}
export async function probe(
  p: ProbeProcesses,
  runtime: ExternalKind,
  cmd: Command,
): Promise<ProbeResult> {
  try {
    switch (runtime) {
      case 'claude-cli': {
        const result = await p.run({ ...cmd, argv: [...cmd.argv, 'auth', 'status'] });
        if (result.code !== 0) return signedOut;
        const status = z
          .object({
            loggedIn: z.boolean(),
            email: identity,
            subscriptionType: identity,
            authMethod: z.string().optional(),
          })
          .parse(JSON.parse(result.stdout));
        if (!status.loggedIn || status.authMethod === 'api_key') return signedOut;
        return ok(
          ['opus', 'sonnet', 'haiku'].map((m) => model(m)),
          status.email,
          status.subscriptionType,
        );
      }
      case 'copilot':
        return await copilot(p, cmd);
      case 'codex':
        return codexProbe(await p.rpc({ ...cmd, argv: [...cmd.argv, 'app-server'] }, true));
      case 'acp':
        return acpProbe(await p.rpc(cmd, false), !!cmd.env.GEMINI_API_KEY, cmd.googleSignIn);
    }
  } catch (error) {
    if (error instanceof KodaError) throw error;
    throw new KodaError('runtime.protocol_error');
  }
}

export async function quota(p: ProbeProcesses, cmd: Command) {
  const [, status, result] = await p.rpc({ ...cmd, argv: [...cmd.argv, 'app-server'] }, true, true);
  const session = z
    .object({ account: z.object({ type: z.literal('chatgpt') }).nullable() })
    .safeParse(status);
  if (!session.success || !session.data.account) return [];
  const window = z
    .object({ usedPercent: z.number().min(0).max(100), resetsAt: z.int().nonnegative().nullish() })
    .nullish();
  const { rateLimits } = z
    .object({ rateLimits: z.object({ primary: window, secondary: window }) })
    .parse(result);
  return Object.entries(rateLimits).flatMap(([key, row]) =>
    row
      ? [
          {
            key,
            used: row.usedPercent,
            resetsAt: row.resetsAt == null ? null : new Date(row.resetsAt * 1000).toISOString(),
          },
        ]
      : [],
  );
}
