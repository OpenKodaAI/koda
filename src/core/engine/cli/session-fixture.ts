import { afterEach, beforeEach } from 'vitest';
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import { MODEL_B, PRV_A, type EngineHarness } from '../runs/testing';
import type { createSessionsService } from '../runs/service';
import type { RunDriver } from '../runner/ports';

interface Session extends Pick<EngineHarness, 'db' | 'send' | 'core' | 'run'> {
  agentId: string;
  conversationId: string;
  state: { kind: RuntimeKind };
  driver: Pick<RunDriver, 'start'>;
  service: Pick<ReturnType<typeof createSessionsService>, 'switchModel'>;
  close(): Promise<void>;
}

export function cliScenario<T extends Session>(create: () => T, start: (h: T) => void) {
  let h: T;
  beforeEach(() => {
    h = create();
    start(h);
  });
  afterEach(async () => {
    await h.close();
  });
  const session = () =>
    h.db.conn.prepare('select * from runtime_sessions where agent_id=?').get(h.agentId);
  async function run(text = 'hello', conversation = h.conversationId) {
    const sent = h.send(conversation, text);
    await h.driver.start(sent.runId);
    return sent.runId;
  }
  function source(text: string) {
    h.state.kind = 'native';
    const { runId } = h.send(h.conversationId, text);
    h.core.transitions.apply(runId, 'final', 'system');
    h.state.kind = 'codex';
    return h.run(runId).session_id as string;
  }
  function change() {
    return h.service.switchModel(
      { id: h.conversationId, modelId: MODEL_B, providerConnectionId: PRV_A },
      'local-desktop',
    );
  }
  function active() {
    return h.db.conn
      .prepare("select * from sessions where conversation_id=? and status='active'")
      .get(h.conversationId) as {
      id: string;
      predecessor_session_id: string | null;
      seed: string;
      handoff_summary_blob: string | null;
    };
  }
  return { session, run, source, change, active };
}
