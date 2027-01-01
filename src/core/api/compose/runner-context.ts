import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as z from 'zod';
import { RuntimeKindSchema } from '@koda/contracts/entities/runtime';
import { autoCompactFromColumn } from '../../engine';
import { ConversationKindSchema } from '@koda/contracts/entities/conversation';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import { InstructionSourceSchema, RunTriggerSchema } from '@koda/contracts/entities/session';
import { TurnContextRefSchema } from '@koda/contracts/entities/context';
import {
  RESULT_PREVIEW_ONLY,
  type AssemblerPorts,
  type ContextRun,
  type HistoryEntry,
  type HistoryToolCall,
  type SentResults,
} from '../../context';
import type { RandomSource } from '../../kernel';
import type { GuardrailsPolicy } from '../../guardrails';
import type { Providers } from '../../providers';
import type { Secrets } from '../../secrets';
import { createLanguages, createProfileStore } from '../../settings';
import type { Storage } from '../../storage';
import { envelopeId, recoverModelResult, wrapUntrusted, type ToolsModule } from '../../tools';
import { channelHistory } from './m7-channel-history';
import { historyWindows } from './runner-history';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * The assembler's ports (L07 §5.1; X's `context.assembler(ports)`) over the real owners, for the
 * run driver (M3 breakdown §2.5 step 9): S's runs, messages and `turn.context` events, the agents
 * table, T's registry and envelope, G's visibility and taint, the providers directory, storage's
 * blobs and the secrets redactor. A tool call's result is replayed from `context_sent_results`
 * (exactly what the model was sent). Missing copies use the redacted blob or a marked preview.
 * An agent message is sent as one assistant/tool pair per model step (`steps.blocks_end`), so
 * the pairs of earlier steps are byte-stable across steps and restarts (L07 §5.1, §5.9).
 */

const STATUS = z.enum(['complete', 'stopped', 'failed', 'streaming', 'superseded', 'deleted']);
const BRANCH = z.enum(['current', 'rewound']);
const CALL_STATUS = z.enum([
  'done',
  'failed',
  'denied',
  'cancelled',
  'unknown',
  'skipped',
  'running',
  'pending',
  'awaiting_approval',
]);
const RESOLUTION = z.enum(['happened', 'run_again', 'skip']).nullable();

interface RunRow {
  initiating_principal: string;
  id: string;
  session_id: string;
  conversation_id: string;
  agent_id: string;
  trigger: string;
  instruction_source: string;
  runtime: string;
  unattended: number;
  permission_mode: string;
  input_message_id: string | null;
  model_id: string;
  provider_connection_id: string;
  kind: string;
  auto_compact: string;
}

interface MessageRow {
  principal: string | null;
  imported: number | null;
  delivered: string | null;
  first_seq: number;
  id: string;
  author_kind: string;
  author_agent_id: string | null;
  run_id: string | null;
  text: string;
  blocks: string;
  status: string;
  branch: string;
}

interface StepRow {
  id: string;
  kind: string;
  blocks_end: number | null;
  provider_call_id: string | null;
  tool_name: string | null;
  args_json: string | null;
  status: string | null;
  result_preview: string | null;
  untrusted: number | null;
  resolution: string | null;
}

// The search projection also includes UI titles, including internal approval keys.
const BlocksSchema = z.array(z.object({ type: z.string(), markdown: z.string().optional() }));

function textOfBlocks(blocks: z.infer<typeof BlocksSchema>): string {
  return blocks
    .flatMap((block) =>
      block.type === 'text' && block.markdown !== undefined ? [block.markdown] : [],
    )
    .join('\n');
}

/** One model step of an agent message: its text and the calls it made. */
interface StepGroup {
  text: string;
  calls: StepRow[];
}

/**
 * Splits an agent message into its model steps (L07 §5.1 section 12): step i owns the blocks from
 * the previous step's `blocks_end` to its own, and the tool steps that follow it. An interrupted
 * tail in older data has no end. It takes the remaining blocks without flattening earlier pairs.
 * With no known boundaries the message stays in one group.
 */
export function stepGroups(
  text: string,
  blocksJson: string,
  steps: readonly StepRow[],
  notices?: ReadonlySet<number>,
): StepGroup[] {
  const parsed = BlocksSchema.safeParse(parseJson(blocksJson));
  const blocks = parsed.success ? parsed.data : [];
  for (const i of notices ?? [])
    if (blocks[i]?.markdown === 'mcp.app_available_off') blocks[i] = { type: 'notice' };
  if (!steps.some((s) => s.kind === 'model' && s.blocks_end !== null)) {
    const prose = parsed.success && !blocks.length ? text : textOfBlocks(blocks);
    return [{ text: prose, calls: steps.filter((s) => s.kind === 'tool') }];
  }
  const groups: (StepGroup & { from: number; to: number })[] = [];
  let from = 0;
  for (const step of steps) {
    if (step.kind === 'model') {
      const to = Math.max(from, Math.min(step.blocks_end ?? from, blocks.length));
      groups.push({ text: '', calls: [], from, to });
      from = to;
    } else if (step.tool_name !== null) {
      const last = groups.at(-1);
      if (last) last.calls.push(step);
      else groups.push({ text: '', calls: [step], from, to: from });
    }
  }
  const last = groups.at(-1);
  if (last) last.to = blocks.length;
  return groups.map((g) => ({ text: textOfBlocks(blocks.slice(g.from, g.to)), calls: g.calls }));
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

export function assemblerPortsOf(
  k: Kernel,
  deps: {
    outputDir(agentId: string): string;
    resources?: AssemblerPorts['resources'];
    compactions?: AssemblerPorts['compactions'];
    secrets: Secrets;
    storage: Storage;
    providers: Late<Providers>;
    policy: GuardrailsPolicy;
    tools: ToolsModule;
    sent: SentResults;
    /** L19: what a follow-up or a transferred request starts from. */
    channels?: { payload(runId: string): string | null };
    /** The envelope ids of wrapped text (injected: rule 4). */
    random: RandomSource;
    environment: AssemblerPorts['environment'];
  },
): AssemblerPorts {
  const { db } = k;
  const profile = createProfileStore(k);
  const languages = createLanguages(k);
  const runRow = db.conn.prepare(
    `select r.id, r.session_id, r.conversation_id, r.agent_id, r.trigger, r.instruction_source, r.runtime,
       r.initiating_principal, r.unattended, r.permission_mode, r.input_message_id, r.model_id, r.provider_connection_id,
       c.kind, c.auto_compact
       from runs r join conversations c on c.id = r.conversation_id where r.id = ?`,
  );
  const agentRow = db.conn.prepare(
    `select a.name, a.role, a.max_output_tokens, a.memory_enabled,
       a.compact_policy, a.instructions_version, v.text as instructions
       from agents a left join agent_instruction_versions v
         on v.agent_id = a.id and v.version = a.instructions_version
      where a.id = ?`,
  );
  const visible = "m.branch = 'current' and m.status not in ('deleted', 'superseded')";
  const missingResults = db.conn
    .prepare(
      `select c.step_id from tool_calls c
       join steps s on s.id = c.step_id
       join messages m on m.id = s.message_id and m.session_id = c.session_id
      where c.session_id = ? and c.result_blob is not null and m.author_kind = 'agent'
        and m.id in (select value from json_each(?))
        and ${visible}
        and not exists (select 1 from context_sent_results r where r.step_id = c.step_id)`,
    )
    .pluck();
  const messageRows = db.conn.prepare(
    `select m.id, m.author_kind, m.author_agent_id, m.run_id, m.text, m.blocks, m.status, m.branch, m.first_seq,
        e.principal, json_extract(e.payload,'$.deliveredBy') delivered, json_extract(e.payload,'$.imported') imported
      from messages m left join session_events e on e.session_id=m.session_id
        and e.seq=m.first_seq and e.type='message.created' and e.message_id=m.id
      where m.session_id = ? and ${visible} and (m.author_kind <> 'system'
          or exists (select 1 from runs i where i.input_message_id = m.id))
        and m.first_seq<=? and m.last_seq<=?
        and not exists (select 1 from runs q where q.session_id=m.session_id and q.input_message_id=m.id
          and q.started_at is null and q.status in ('queued','held','paused')
          and not exists (select 1 from runs s where s.session_id=q.session_id
            and s.input_message_id=m.id and s.started_at is not null))
        order by m.ord desc limit ?`,
  );
  const shared = channelHistory(db);
  const appNotices = db.conn
    .prepare(
      `select json_extract(e.payload,'$.index') from session_events e
    join steps s on s.id=e.step_id and s.message_id=e.message_id and s.kind='tool'
    where e.message_id=? and e.type='message.block_closed'
    and json_extract(e.payload,'$.block.markdown')='mcp.app_available_off'`,
    )
    .pluck();
  const stepRows = db.conn.prepare(
    `select s.id, s.kind, s.blocks_end, c.provider_call_id, c.tool_name, c.args_json, c.status,
       c.result_preview, c.untrusted, c.resolution
       from steps s left join tool_calls c on c.step_id = s.id
      where s.message_id = ? order by s.ord`,
  );
  const turnEvent = db.conn
    .prepare(
      `select payload from session_events where run_id = ? and type = 'turn.context'
        order by seq desc limit 1`,
    )
    .pluck();
  const agentName = db.conn.prepare('select name from agents where id = ?').pluck();
  const directory = () => deps.providers.get().directory;
  const setting = (key: string): unknown => k.settings.get(key);

  // A legacy or recovered envelope must be stable even while writes are unavailable.
  const recoveryId = (stepId: string) =>
    createHash('sha256').update(stepId).digest('hex').slice(0, 16);
  // Each copy gets a fresh local id. Reuse its envelope across steps to keep the prefix stable.
  const historyText = (row: MessageRow, text: string) =>
    row.imported === 1 && text.length
      ? wrapUntrusted(text, { id: recoveryId(row.id), source: 'import:' + row.id, origin: null })
      : text;
  const preview = (row: StepRow): string | null => {
    if (row.result_preview === null) return null;
    const text = `${row.result_preview}\n${RESULT_PREVIEW_ONLY}`;
    if (row.untrusted !== 1) return text;
    return wrapUntrusted(text, {
      id: recoveryId(row.id),
      source: row.tool_name ?? 'tool',
      origin: null,
    });
  };
  const recover = async (sessionId: string, ids: string[]) => {
    const results = new Map<string, string>();
    for (const stepId of missingResults.all(sessionId, JSON.stringify(ids)) as string[]) {
      const text = await recoverModelResult(
        { db, registry: deps.tools.registry, results: deps.tools.results },
        stepId,
        recoveryId(stepId),
      );
      if (text !== undefined) results.set(stepId, text);
    }
    return results;
  };
  const toolCall = (row: StepRow, recovered: ReadonlyMap<string, string>): HistoryToolCall => {
    const sent = deps.sent.get(row.id);
    const restored = recovered.get(row.id);
    if (sent === undefined && restored !== undefined) {
      // A storage fault must not suppress a result already recovered from the blob.
      db.whenIdle(() => deps.sent.record(row.id, restored));
    }
    return {
      stepId: row.id,
      searchOrigin:
        row.tool_name === 'read_tool_output' ? deps.tools.results.searchOrigin(row.id) : undefined,
      providerCallId: row.provider_call_id,
      toolName: row.tool_name ?? '',
      args: parseJson(row.args_json ?? '{}'),
      status: CALL_STATUS.parse(row.status),
      modelResult: sent ?? restored ?? preview(row),
      resolution: RESOLUTION.parse(row.resolution),
    };
  };

  const windows = historyWindows(db, (sessionId, end, limit) =>
    (messageRows.all(sessionId, end, end, limit) as MessageRow[]).reverse(),
  );
  return {
    ...(deps.resources ? { resources: deps.resources } : {}),
    ...(deps.compactions ? { compactions: deps.compactions } : {}),
    runs: {
      run(runId): ContextRun | undefined {
        const row = runRow.get(runId) as RunRow | undefined;
        if (!row) return undefined;
        const model = directory().model(row.model_id);
        const brand = directory().connection(row.provider_connection_id)?.brand ?? 'custom';
        return {
          runId: row.id,
          sessionId: row.session_id,
          conversationId: row.conversation_id,
          conversationKind: ConversationKindSchema.parse(row.kind),
          agentId: row.agent_id,
          initiatingPrincipal: PrincipalSchema.parse(row.initiating_principal),
          trigger: RunTriggerSchema.parse(row.trigger),
          instructionSource: InstructionSourceSchema.parse(row.instruction_source),
          unattended: row.unattended === 1,
          permissionMode: PermissionModeSchema.parse(row.permission_mode),
          inputMessageId: row.input_message_id,
          runtime: RuntimeKindSchema.parse(row.runtime),
          modelId: row.model_id,
          modelSlug: model?.slug ?? row.model_id.slice(row.model_id.indexOf(':') + 1),
          providerBrand: brand,
          autoCompact: autoCompactFromColumn(row.auto_compact),
          sessionTainted: deps.policy.taint.state(row.session_id) === 'tainted',
        };
      },
    },
    agents: {
      forAgent(agentId) {
        const row = agentRow.get(agentId) as
          | {
              name: string;
              role: string;
              max_output_tokens: number | null;
              memory_enabled: number;
              compact_policy: string;
              instructions_version: number;
              instructions: string | null;
            }
          | undefined;
        if (!row) return undefined;
        return {
          agentId,
          name: row.name,
          role: row.role,
          instructions: row.instructions ?? '',
          instructionsVersion: row.instructions_version,
          locale: languages.agents(),
          maxOutputTokens: row.max_output_tokens,
          outputDir: deps.outputDir(agentId),
          memoryEnabled: row.memory_enabled === 1,
          compactPolicy: row.compact_policy === 'off' ? 'off' : 'auto',
          userName: profile.get()?.name ?? '',
        };
      },
    },
    environment: deps.environment,
    tools: {
      definitionsFor(runId, visible, contextWindow) {
        return deps.tools.registry.contextFor(runId, visible, contextWindow).map((view) => {
          return {
            name: view.name,
            description: view.description,
            inputSchema: view.inputSchema,
            ...(view.onDemand ? { onDemand: true } : {}),
            group: view.group,
            origin: view.origin,
            originRef: view.originRef,
            effectiveClasses: view.effectiveClasses,
            deferred: view.deferred,
          };
        });
      },
    },
    guardrails: { visibleClasses: (runId) => deps.policy.guardrails.visibleClasses(runId) },
    profiles: {
      profileOf: (modelId) => directory().model(modelId)?.profile,
      identity(id) {
        const m = directory().model(id);
        return m
          ? {
              modelSlug: m.slug,
              providerBrand: directory().connection(m.connectionId)?.brand ?? 'custom',
            }
          : undefined;
      },
    },
    messages: {
      async history(sessionId, forAgent) {
        const view = shared(sessionId, forAgent);
        const out: HistoryEntry[] = [];
        // A message may be deleted while its blob is read. Only the fresh visible rows below
        // can publish a recovered result or restore its history copy.
        const restored = new Map<string, ReadonlyMap<string, string>>();
        for (const { session, rows } of windows(sessionId)) {
          if (rows.some((row) => row.author_kind === 'agent'))
            restored.set(
              session,
              await recover(
                session,
                rows.map((r) => r.id),
              ),
            );
        }
        for (const { session, rows } of windows(sessionId)) {
          const recovered = restored.get(session) ?? new Map<string, string>();
          for (const row of rows) {
            const status = STATUS.parse(row.status);
            const branch = BRANCH.parse(row.branch);
            const other = view.attributed(row);
            if (other === 'left out') continue;
            if (other) {
              out.push({ ...other, status, branch });
              continue;
            }
            // A run that Koda started has a system message as its input (L18 §5.8). A delivered
            // result is news to this session, not something its own agent said here (L06 §5.10).
            if (row.author_kind !== 'agent' || row.delivered) {
              out.push({
                kind: 'user',
                messageId: row.id,
                ...(row.principal === null
                  ? {}
                  : { principal: PrincipalSchema.parse(row.principal) }),
                triggeredRunId: view.runOf(row.id),
                text: historyText(row, view.textOf(row)),
                authorLabel: row.delivered
                  ? ((agentName.get(row.author_agent_id) as string | undefined) ?? null)
                  : null,
                deliveredBy: row.delivered
                  ? z
                      .object({ runId: z.string(), taint: z.enum(['clean', 'exposed', 'tainted']) })
                      .parse(parseJson(row.delivered))
                  : null,
                status,
                branch,
              });
            } else {
              const steps = stepRows.all(row.id) as StepRow[];
              const notices = row.blocks.includes('mcp.app_available_off')
                ? new Set(appNotices.all(row.id) as number[])
                : undefined;
              for (const group of stepGroups(row.text, row.blocks, steps, notices)) {
                out.push({
                  kind: 'assistant',
                  messageId: row.id,
                  runId: row.run_id,
                  text: historyText(row, group.text),
                  reasoning: null,
                  toolCalls: group.calls.map((row) => toolCall(row, recovered)),
                  status,
                  branch,
                });
              }
            }
          }
        }
        return out;
      },
      text: (messageId) =>
        db.conn.prepare('select text from messages where id = ?').pluck().get(messageId) as
          string | undefined,
      replyToOf: (messageId) =>
        (db.conn.prepare('select reply_to_id from messages where id = ?').pluck().get(messageId) as
          string | null | undefined) ?? null,
      handoffSummary(sessionId) {
        const blob = db.conn
          .prepare("select handoff_summary_blob from sessions where id=? and seed='handoff'")
          .pluck()
          .get(sessionId) as string | null | undefined;
        if (!blob) return null;
        const file = deps.storage.blobs.resolve(blob);
        if (!file) return null;
        const bytes = readFileSync(file.path);
        return 'blb_' + createHash('sha256').update(bytes).digest('hex') === blob
          ? bytes.toString('utf8')
          : null;
      },
      triggerPayload: (runId) => deps.channels?.payload(runId) ?? null,
    },
    turnContexts: {
      forRun(runId) {
        const payload = turnEvent.get(runId) as string | undefined;
        if (payload === undefined) return undefined;
        const parsed = TurnContextRefSchema.safeParse(parseJson(payload));
        return parsed.success ? parsed.data : undefined;
      },
      async put(runId, bytes) {
        const blob = await deps.storage.blobs.put(bytes, { kind: 'turn_context', id: runId });
        return { blobId: blob.id, sha256: blob.id.slice('blb_'.length) };
      },
      read(blobId) {
        try {
          return new Uint8Array(readFileSync(deps.storage.blobs.pathOf(blobId)));
        } catch {
          return undefined;
        }
      },
    },
    envelope: {
      wrap: (source, text) =>
        wrapUntrusted(text, { id: envelopeId(deps.random), source, origin: null }),
    },
    redactor: { redact: (text) => ({ text: deps.secrets.redactor.redact(text).text }) },
    timeZone: () => {
      const zone = setting('timezone');
      return typeof zone === 'string' ? zone : 'auto';
    },
  };
}
