import type { RunView } from '@koda/contracts/entities/session';
import type { MockState } from '../state';
import type { ConversationLog } from './sessions';
import { selectedCredential } from './credential-holds';
import { loadScript } from './script-loader';
import { compileTurn, type PlaybackAction } from './playback';

type Script = ReturnType<typeof loadScript>;
interface Connection {
  script: Script;
  calls: Record<string, unknown>[];
}

function takeTurn(script: Script, text: string, instructions: string, tools: string[]) {
  const index = script.turns.findIndex(
    ({ when }) =>
      text.includes(when.lastUserIncludes ?? '') &&
      instructions.includes(when.systemIncludes ?? '') &&
      (when.toolResultFor === undefined || tools.includes(when.toolResultFor)),
  );
  return index < 0 ? undefined : script.turns.splice(index, 1)[0];
}

/** A loaded script is local to a provider connection. A new load starts a fresh call log. */
export class MockScripts {
  private readonly connections = new Map<string, Connection>();

  load(connectionId: string, value: unknown) {
    const script = loadScript(value);
    this.connections.set(connectionId, { script, calls: [] });
    return { turns: script.turns.length };
  }

  calls(connectionId: string) {
    return this.connections.get(connectionId)?.calls ?? [];
  }

  actions(
    state: MockState,
    log: ConversationLog,
    run: RunView,
    initialTool?: string,
  ): PlaybackAction[] | undefined {
    const conversation = state.conversation(log.conversationId);
    const agent = state.agent(run.agentId);
    const id = conversation.providerConnectionId ?? agent.providerId;
    if (!id || !this.connections.has(id)) return;
    const message = log.messages.find((row) => row.message.id === run.inputMessageId);
    const block = message?.message.blocks.find((item) => item.type === 'text');
    const text = block?.type === 'text' ? block.markdown : '';
    const next = (tools: string[]): PlaybackAction => ({
      kind: 'script',
      ms: 0,
      play: () => {
        const entry = this.connections.get(id);
        if (!entry) return [{ kind: 'finish', ms: 0 }];
        const credential = selectedCredential(state, run.agentId, id);
        if (credential?.status === 'error' || credential?.status === 'signed-out')
          return [
            { kind: 'credentials', ms: 0, credentialId: credential.id, rejected: false },
            next(tools),
          ];
        const { script, calls } = entry;
        // Retain the sequence of calls and result names, never the user's prompt or raw arguments.
        if (calls.length < 1_000)
          calls.push({
            modelId: run.modelId,
            prompt: tools.map((toolName) => ({ role: 'tool', toolName })),
          });
        const turn = takeTurn(script, text, agent.instructions, tools);
        if (!turn)
          return script.strict
            ? [{ kind: 'failure', ms: 0, code: 'provider.bad_response' }]
            : [{ kind: 'finish', ms: 0 }];
        // Count the same prompt fields the player matched without retaining their contents.
        const chars = agent.instructions.length + text.length + tools.join('').length;
        const results = new Set<string>();
        const actions = compileTurn(turn.step(chars), calls.length - 1, results, turn.delayMs);
        if (turn.failure === 'provider.auth_failed' && credential)
          actions.push(
            { kind: 'credentials', ms: 0, credentialId: credential.id, rejected: true },
            next(tools),
          );
        else if (turn.failure) actions.push({ kind: 'failure', ms: 0, code: turn.failure });
        else if (results.size && (!turn.finish || turn.finish === 'tool-calls'))
          actions.push(next([...results]));
        else actions.push({ kind: 'finish', ms: 0 });
        return actions;
      },
    });
    // Consume a turn only when the player reaches it. A declined approval may end the run early.
    return initialTool ? [next([initialTool])] : [{ kind: 'think', ms: 0 }, next([])];
  }
}
