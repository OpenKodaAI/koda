import { blockTarget } from '../../artifacts';
import { nativeFileLimit, type NativeContext } from '../../integrations';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { ToolCallRequest } from '../../tools';
import { whatsappChats } from '../../work/bridges';
import type { buildContent } from './content';
import type { M3Area } from './m3';
import type { Kernel } from './types';

/** What the tools of the chat bridges get beside their account (L16 §5.12, L09 §5.6.4). */

export interface BridgeToolDeps {
  m3: Pick<M3Area, 'guardrails'>;
  content: Pick<ReturnType<typeof buildContent>, 'artifacts'>;
  secrets: Pick<Secrets, 'redactor'>;
}

const denied = () => new KodaError('guardrail.denied');

/**
 * The bytes of a file that the tool call names. Only what is registered as an artifact of this
 * agent can be sent, and outside instructions only reach the files of their own conversation. The
 * policy decided before whether the file may go without a question.
 */
function attachmentReader(
  k: Pick<Kernel, 'db'>,
  { m3, content, secrets }: BridgeToolDeps,
  { runId, agentId, sessionId }: ToolCallRequest,
): NonNullable<NativeContext['readAttachment']> {
  const find = k.db.conn
    .prepare(
      `select id from artifacts
        where (id = ? or path = ?) and agent_id = ? and state = 'present' and host_id is null`,
    )
    .pluck();
  let read = 0;
  return async (file, signal) => {
    signal.throwIfAborted();
    const run = m3.guardrails.runs.forRun(runId);
    // A path of a host could name another file of the same name here, so its runs send none.
    if (!run || run.hostId || run.agentId !== agentId || run.sessionId !== sessionId)
      throw denied();
    const id = find.get(file, file, agentId);
    const owner = { agentId, sessionId, runId, outputDir: run.outputDir };
    const target = typeof id === 'string' ? blockTarget(k.db, owner, id) : undefined;
    if (!target) throw new KodaError('artifact.path_forbidden');
    const source = await content.artifacts.blockSource(owner, target, nativeFileLimit - read);
    signal.throwIfAborted();
    if (!source.bytes) throw denied();
    read += source.bytes.byteLength;
    if (
      secrets.redactor.containsSecret(source.name) ||
      secrets.redactor.containsSecret(Buffer.from(source.bytes).toString('utf8'))
    )
      throw denied();
    return { bytes: source.bytes, name: source.name, mime: source.mime };
  };
}

const SEND_FILES = new Set(['telegram', 'discord']);

export type BridgeToolAccess = (
  call: ToolCallRequest,
  integrationId: string,
  accountId: string,
) => Pick<NativeContext, 'readAttachment' | 'chats'>;

export const bridgeToolAccess =
  (k: Pick<Kernel, 'db' | 'clock'>, deps: BridgeToolDeps): BridgeToolAccess =>
  (call, integrationId, accountId) => ({
    ...(SEND_FILES.has(integrationId) ? { readAttachment: attachmentReader(k, deps, call) } : {}),
    ...(integrationId === 'whatsapp' ? { chats: whatsappChats(k, accountId) } : {}),
  });
