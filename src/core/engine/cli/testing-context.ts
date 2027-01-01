import type { ContextRun } from '../../context';
import type { engineHarness } from '../runs/testing';
import { requireRun } from '../runs/rows';
import type { CliDeps } from './ports';

export function testContext(
  h: ReturnType<typeof engineHarness>,
  dir: string,
  objects: Map<string, string>,
  state: { tainted: boolean },
  agentId: string,
): CliDeps['context'] {
  const { conn } = h.db;
  return {
    agents: {
      forAgent: () => ({
        agentId,
        name: 'Ada',
        role: 'Writer',
        instructions: 'Write.',
        instructionsVersion: 1,
        locale: 'en',
        maxOutputTokens: null,
        outputDir: dir,
        memoryEnabled: false,
        compactPolicy: 'auto',
        userName: 'User',
      }),
    },
    profiles: { profileOf: () => undefined },
    runs: {
      run(id) {
        const row = requireRun(h.db, id);
        return {
          runId: id,
          agentId: row.agent_id,
          conversationId: row.conversation_id,
          sessionId: row.session_id,
          initiatingPrincipal: row.initiating_principal,
          trigger: row.trigger,
          runtime: row.runtime,
          modelId: row.model_id,
          modelSlug: row.model_id.split(':')[1],
          providerBrand: 'openai',
          instructionSource: row.instruction_source,
          inputMessageId: row.input_message_id,
          unattended: !!row.unattended,
          permissionMode: row.permission_mode,
          sessionTainted: state.tainted,
          conversationKind: h.conversations.get(row.conversation_id)?.kind,
          autoCompact: 'inherit',
        } as ContextRun;
      },
    },
    messages: {
      text: (id) =>
        conn.prepare('select text from messages where id=?').pluck().get(id) as string | undefined,
      replyToOf: () => null,
      history: (id) => {
        const previous = conn
          .prepare("select predecessor_session_id from sessions where id=? and seed='handoff'")
          .pluck()
          .get(id);
        const entries = (sessionId: string) =>
          (
            conn
              .prepare(
                "select id,text from messages where session_id=? and branch='current' and status='complete' and author_kind!='system' order by ord",
              )
              .all(sessionId) as { id: string; text: string }[]
          ).map((m) => ({
            kind: 'user' as const,
            messageId: m.id,
            triggeredRunId: null,
            text: m.text,
            authorLabel: null,
            deliveredBy: null,
            status: 'complete' as const,
            branch: 'current' as const,
          }));
        return [
          ...(typeof previous === 'string' ? entries(previous).slice(-6) : []),
          ...entries(id),
        ];
      },
      triggerPayload: () => null,
      handoffSummary: (id) =>
        objects.get(
          String(
            conn.prepare('select handoff_summary_blob from sessions where id=?').pluck().get(id),
          ),
        ) ?? null,
    },
    redactor: { redact: (text) => ({ text: text.replaceAll('sensitive', '[redacted]') }) },
    envelope: { wrap: (source, text) => '<untrusted_content>' + text + '</untrusted_content>' },
  };
}
