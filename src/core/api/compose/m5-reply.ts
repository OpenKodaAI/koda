import { relative, resolve, sep } from 'node:path';
import * as z from 'zod';
import { blockTarget, runRoot } from '../../artifacts';
import { bridgeThread } from '../../engine';
import { normaliseUrl, replyInPlace } from '../../guardrails';
import { extractUrls } from '../../tools';
import type { IntegrationDecision, RunPolicyFacts } from '../../guardrails';
import type { Kernel } from './types';

type Policy = Pick<Kernel, 'db' | 'clock'>;
interface Input {
  run: RunPolicyFacts;
  integrationId: string;
  accountId: string;
  name: string;
  args: Readonly<Record<string, unknown>>;
  recipientArgs: readonly string[];
  replyTool: boolean;
}

const single = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^:\s,\p{Cc}]+$/u);
const attachment = z.string().min(1).max(32_768);
const files = { attachments: z.array(attachment).max(100).optional() };
const text = z.string().min(1);
const telegram = z
  .strictObject({
    chat_id: single,
    text: text.optional(),
    ...files,
    link_preview_options: z.strictObject({ is_disabled: z.literal(true) }).optional(),
  })
  .refine((a) => a.text || a.attachments?.length);

// The catalogue authorizes the tool. Only audited payloads with no secondary destinations
// or opaque content qualify for the exception. Other valid payloads use normal approval.
const shapes = new Map<string, z.ZodType>([
  ['telegram/reply', telegram],
  ['telegram/reply_group', telegram],
  [
    'slack/slack_send_message',
    z.strictObject({
      channel: single,
      text,
      ...files,
      unfurl_media: z.literal(false).optional(),
      unfurl_links: z.literal(false).optional(),
    }),
  ],
  [
    'discord/reply',
    z.strictObject({ channel_id: single, content: text, ...files, flags: z.literal(4).optional() }),
  ],
  ['gmail/reply', z.strictObject({ to: single, body: text, subject: text.optional(), ...files })],
  [
    'whatsapp/send_text',
    z.strictObject({ to: single, text, preview_url: z.literal(false).optional() }),
  ],
  ['intercom/reply', z.strictObject({ conversation_id: single, body: text })],
]);

function recipientOf({ integrationId, accountId, recipientArgs, args }: Input) {
  const targets = recipientArgs.flatMap((key) => {
    const value = args[key];
    if (value === undefined) return [];
    return Array.isArray(value) ? (value as unknown[]) : [value];
  });
  const parsed = z.array(z.string().min(1)).nonempty().safeParse(targets);
  if (!parsed.success) return null;
  const [first] = parsed.data;
  // A multi-recipient send must never match a rule for one member of the group.
  const target =
    first && parsed.data.length === 1 && !first.startsWith('[')
      ? first
      : JSON.stringify(parsed.data);
  return { integrationId, accountId, target };
}

function links(args: Input['args']) {
  const pending: unknown[] = Object.values(args).reverse();
  const urls = new Set<string>();
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === 'string') {
      for (const url of extractUrls(value)) urls.add(url);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value).reverse()) pending.push(child);
    }
  }
  return [...urls];
}

const verbatimUrl = /\bhttps?:\/\/[^\s<>"'`]+/gi;

function unambiguous(value: unknown) {
  if (typeof value !== 'string') return true;
  // Never let the display extractor strip a different URL into a verbatim match.
  const remainder = value.replace(verbatimUrl, (raw) =>
    extractUrls(raw)[0] === raw && normaliseUrl(raw) ? ' ' : raw,
  );
  return !/(?:\/\/|www\.|\b(?:https?|data|mailto|file|javascript|tg):)/i.test(remainder);
}

const receipt = z.strictObject({
  key: z.string(),
  text: z.string().min(1),
  blocks: z
    .string()
    .transform((raw, ctx) => {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom' });
        return z.NEVER;
      }
    })
    .pipe(z.array(z.strictObject({ type: z.literal('text'), markdown: z.string() })).nonempty()),
});

function deliveryOf(k: Policy, input: Input) {
  const { run, accountId, integrationId } = input;
  const rows = k.db.conn
    .prepare(
      `select d.thread_key as key,m.text,m.blocks
    from runs r join sessions s on s.id=r.session_id and s.conversation_id=r.conversation_id
    join conversations c on c.id=r.conversation_id and c.active_session_id=s.id
    join agents g on g.id=r.agent_id and g.id=c.lead_agent_id
    join integration_account_agents b on b.agent_id=g.id and b.account_id=@accountId
    join integration_accounts a on a.id=b.account_id and a.integration_id=@integrationId
    join engine_external_deliveries d on d.conversation_id=c.id and d.run_id=r.id
      and d.thread_key=c.external_thread_key and d.instruction_source=r.instruction_source
    join messages m on m.id=d.message_id and m.id=r.input_message_id
      and m.conversation_id=c.id and m.session_id=s.id
    where r.id=@runId and r.agent_id=@agentId and r.session_id=@sessionId and c.id=@conversationId
      and r.trigger='channel' and r.initiating_principal='system' and r.unattended=1
      and r.instruction_source='external' and r.status='running' and r.root_run_id=r.id
      and r.runtime='native' and r.host_id is null and s.status='active' and c.origin='bridge' and c.hidden=1
      and c.kind='dm' and c.deleted_at is null and m.author_kind='user' and m.status='complete'
      and m.branch='current' and m.version_of is null and m.copied_from_id is null and g.state='active' and g.perm_audience='anyone'
      and not exists(select 1 from guardrail_narrowings n where n.tbl='agents'
        and n.row_key=g.id and n.col in ('*','perm_audience'))
      and a.status='connected' and (a.expires_at is null or a.expires_at>@now) limit 2`,
    )
    .all({
      runId: run.runId,
      agentId: run.agentId,
      sessionId: run.sessionId,
      conversationId: run.conversationId ?? null,
      accountId,
      integrationId,
      now: k.clock.now(),
    });
  const result = receipt.safeParse(rows.length === 1 ? rows[0] : null);
  if (!result.success) return null;
  const { key, text, blocks } = result.data;
  const chunks = blocks.map((block) => block.markdown);
  if (chunks.join('\n') !== text) return null;
  const delivery = bridgeThread(key);
  if (!delivery || delivery.accountId !== accountId) return null;
  const { chatId: target, senderId: sender } = delivery;
  if (!single.safeParse(target).success || !single.safeParse(sender).success) return null;
  return { accountId, target, sender, urls: chunks.join('').match(verbatimUrl) ?? [] };
}

/** A file that this run wrote. An agent's own file may be older, as long as this version is new. */
function created(k: Policy, run: RunPolicyFacts, file: string) {
  const id = k.db.conn
    .prepare(
      `select a.id from artifacts a join artifact_versions v
    on v.artifact_id=a.id and v.version=a.current_version and v.content_hash=a.content_hash
      and v.size_bytes=a.size_bytes
    where (a.id=@file or a.path=@file) and v.run_id=@run and v.author='agent'
      and (a.run_id=v.run_id or @external=0)`,
    )
    .pluck()
    .get({ file, run: run.runId, external: run.instructionSource === 'external' ? 1 : 0 });
  if (typeof id !== 'string' || !run.conversationId) return false;
  const item = blockTarget(k.db, run, id);
  if (!item || resolve(item.path) !== item.path) return false;
  const root = runRoot(run.outputDir, {
    external: run.instructionSource === 'external',
    conversationId: run.conversationId,
  });
  const name = relative(root, item.path);
  return !!k.db.conn
    .prepare(
      `select 1 from tool_calls t join steps s on s.id=t.step_id
    and s.run_id=t.run_id and s.session_id=t.session_id
    where t.run_id=? and t.session_id=? and t.agent_id=? and t.status='done'
    and t.tool_name in ('write_file','create_artifact') and t.executor='koda'
    and s.status='done' and s.kind='tool' and t.host_id is null
    and t.target=json_extract(t.args_json,'$.path') and t.target in (?,?,?)`,
    )
    .get(run.runId, run.sessionId, run.agentId, item.path, name, name.split(sep).join('/'));
}

function reservations(k: Policy, run: RunPolicyFacts) {
  // The pipeline writes the reservation before yielding to another call. Audit rows
  // survive conversation deletion, so clearing history cannot reset the hourly budget.
  const since = k.clock.now() - 3_600_000;
  const params = {
    run: run.runId ?? '',
    agent: run.agentId,
    step: run.recheckStepId ?? null,
    since,
  };
  return k.db.conn
    .prepare<typeof params, { runCount: number; hourCount: number }>(
      `
    select count(*) filter(where run_id=@run) as runCount, count(*) filter(where at>@since) as hourCount
    from guardrail_decisions where agent_id=@agent and (run_id=@run or at>@since) and decision='allow'
      and (@step is null or run_id<>@run or step_id is not @step)
      and json_extract(reason_codes,'$[0]')='preauthorised_send'`,
    )
    .get(params);
}

function reviewedPayload({ args, integrationId, name }: Input, target: string) {
  const shape = shapes.get(integrationId + '/' + name);
  if (!shape?.safeParse(args).success || !Object.values(args).every(unambiguous)) return false;
  const actual = args.chat_id ?? args.channel_id ?? args.channel ?? args.to ?? args.conversation_id;
  return actual === target;
}

/** What a recipient rule of an automation asks of a message while the run is tainted (§5.14). */
function plain(k: Policy, input: Input, target: string): boolean {
  if (!reviewedPayload(input, target)) return false;
  const attachments = files.attachments.parse(input.args.attachments) ?? [];
  return attachments.every((file) => created(k, input.run, file));
}

function qualifies(k: Policy, input: Input, target: string, urls: string[]) {
  const { run, args, accountId, replyTool } = input;
  if (!replyTool || !run.agentMacValid || !run.flags.send || run.instructionSource !== 'external')
    return false;
  if (!reviewedPayload(input, target)) return false;
  const delivery = deliveryOf(k, input);
  if (!delivery) return false;
  const counts = reservations(k, run);
  if (!counts) return false;
  const attachments = files.attachments.parse(args.attachments) ?? [];
  return replyInPlace({
    accountId,
    target,
    replyTool,
    urls,
    attachments,
    delivery,
    createdByRun: attachments.filter((file) => created(k, run, file)),
    ...counts,
  });
}

export function replyFacts(
  k: Policy,
  input: Input,
): Pick<IntegrationDecision, 'recipient' | 'replyInPlace' | 'urls' | 'plain'> {
  const recipient = recipientOf(input);
  const urls = links(input.args);
  return {
    recipient,
    urls,
    plain: !!recipient && plain(k, input, recipient.target),
    replyInPlace: !!recipient && qualifies(k, input, recipient.target, urls),
  };
}
