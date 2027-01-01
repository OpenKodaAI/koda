import * as z from 'zod';
import {
  ExternalRuntimeAckSchema,
  ExternalRuntimeAcksSchema,
  RuntimeAckRowSchema,
} from '@koda/contracts/entities/agent-parts';
import { AccountIdSchema } from '@koda/contracts/entities/integrations';
import type { TaintState } from '@koda/contracts/entities/guardrails';
import { KodaError } from '../kernel';

export interface ReplyFacts {
  accountId: string;
  target: string;
  replyTool: boolean;
  urls: readonly string[];
  attachments: readonly string[];
  delivery: { accountId: string; target: string; sender: string; urls: readonly string[] };
  createdByRun: readonly string[];
  runCount: number;
  hourCount: number;
}
const below = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n < max;
export function replyInPlace(f: ReplyFacts) {
  const { delivery, target } = f;
  return (
    f.replyTool &&
    f.accountId === delivery.accountId &&
    target.length > 0 &&
    (target === delivery.target || target === delivery.sender) &&
    f.urls.every((url) => delivery.urls.includes(url)) &&
    f.attachments.every((file) => f.createdByRun.includes(file)) &&
    below(f.runCount, 10) &&
    below(f.hourCount, 60)
  );
}

export interface ExternalRequest {
  audience: string;
  runtime: string;
  targetKey: string;
  acks: unknown;
  /** Unenforced approval, scope and denylist rows for this session. */
  rows: readonly z.infer<typeof RuntimeAckRowSchema>[];
  memory: 'off' | 'pinned' | 'pinned-and-recall';
  knowledge: boolean;
}
const session = ExternalRuntimeAckSchema.pick({ runtime: true, targetKey: true });
function acknowledged(request: ExternalRequest) {
  const { runtime, targetKey } = request;
  if (!session.safeParse({ runtime, targetKey }).success) return false;
  if (runtime === 'native') return true;
  const parsed = ExternalRuntimeAcksSchema.safeParse(request.acks);
  const rows = z.array(RuntimeAckRowSchema).max(3).safeParse(request.rows);
  if (!parsed.success || !rows.success) return false;
  if (!rows.data.length) return true;
  return parsed.data.some(
    (ack) =>
      ack.runtime === runtime &&
      ack.targetKey === targetKey &&
      rows.data.every((required) =>
        ack.rows.some(
          (row) =>
            row.key === required.key && (row.letter === 'N' || row.letter === required.letter),
        ),
      ),
  );
}
export function externalAccess(request: ExternalRequest) {
  if (request.audience !== 'anyone' || !acknowledged(request)) return null;
  return {
    memorySearch: request.memory === 'pinned-and-recall',
    pinnedMemory: request.memory !== 'off',
    knowledgeSearch: request.knowledge,
    workspaceMemory: false,
    skillScope: 'agent' as const,
    mentions: false,
    taint: 'tainted' as const,
  };
}
const component = z
  .string()
  .min(1)
  .max(512)
  .refine((s) => !/[\uD800-\uDFFF]/u.test(s));
export function bridgeKey(accountId: string, chatId: string, senderId: string) {
  const parsed = z
    .tuple([AccountIdSchema, component, component])
    .safeParse([accountId, chatId, senderId]);
  if (!parsed.success) throw new KodaError('run.external_session_required');
  return parsed.data.map((s) => encodeURIComponent(s)).join(':');
}
export function deliverMessage(
  text: string,
  taint: TaintState,
  mark: () => void,
  untrusted: (text: string, source: string) => string,
) {
  if (taint !== 'tainted') return text;
  const wrapped = untrusted(text, 'delivery');
  mark();
  return wrapped;
}
