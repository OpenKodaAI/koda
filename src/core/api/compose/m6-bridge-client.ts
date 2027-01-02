import * as z from 'zod';
import { runtimeKindOf, type MediationDeps, type RuntimeAnswer } from '../../runtimes';
import { canonicalJson, toolDigest, type ToolCallRequest } from '../../tools';
import type { Kernel } from './types';
import type { M6BridgeDeps } from './m6-bridge';
import { blocked } from './m6-bridge-access';
import type { TurnScope } from './m6-bridge-actions';
import { claudeInput, codexInput, copilotInput, formInput } from './m6-bridge-input';
import { runtimeTerminals } from './m6-bridge-terminal';

const path = z.string().min(1).max(4096);
const read = z.object({
  path,
  line: z.int().positive().nullish(),
  limit: z.int().positive().max(10000).nullish(),
});
const write = z.object({ path, content: z.string().max(10_485_760) });
export function runtimeClient(
  k: Kernel,
  d: M6BridgeDeps,
  scope: TurnScope,
  run: (call: ToolCallRequest, signal: AbortSignal) => Promise<RuntimeAnswer>,
) {
  const { start, turn } = scope;
  async function execute(
    toolName: string,
    args: object,
    signal: AbortSignal,
    stepId: string = k.ids.next('stp'),
  ) {
    const { ok, text } = await run(
      {
        toolName,
        args,
        stepId,
        runId: turn.runId,
        sessionId: start.sessionId,
        agentId: start.agentId,
        providerCallId: toolDigest(canonicalJson([turn.runId, stepId])),
      },
      signal,
    );
    if (!ok) throw blocked();
    return text;
  }
  const terminals = runtimeTerminals(k, d, scope, execute);
  async function readText(input: unknown, signal: AbortSignal) {
    const data = read.parse(input);
    const text = await execute(
      'read_file',
      {
        path: data.path,
        ...(data.line ? { offset_line: data.line } : {}),
        ...(data.limit ? { limit_lines: data.limit } : {}),
      },
      signal,
    );
    if (!text.startsWith('{')) return { content: text };
    return z.object({ content: z.string() }).parse(JSON.parse(text));
  }
  const invoke: MediationDeps['clientTool'] = async (s, t, { input, tool }, signal) => {
    if (s !== start || t !== turn) throw blocked();
    const kind = runtimeKindOf(start);
    const ask = (params: object) => {
      // Never copy a protected value into a visible question or change a selectable answer.
      const content = canonicalJson(params);
      if (d.redactor.redact(content).text !== content) throw blocked();
      return execute('ask_user', params, signal);
    };
    if (kind === 'codex' && tool === 'item/tool/requestUserInput') return codexInput(input, ask);
    if (kind === 'codex' && tool === 'mcpServer/elicitation/request')
      return formInput(k, input, ask);
    if (kind === 'claude-cli' && tool === 'AskUserQuestion') return claudeInput(input, ask);
    if (kind === 'copilot' && tool === 'userInput') return copilotInput(input, ask);
    if (
      kind !== 'acp' ||
      z.object({ sessionId: z.string() }).parse(input).sessionId !== scope.externalId
    )
      throw blocked();
    switch (tool) {
      case 'fs/read_text_file':
        return readText(input, signal);
      case 'fs/write_text_file':
        await execute('write_file', write.parse(input), signal);
        return {};
      case 'elicitation/create':
        return formInput(k, input, ask);
      default:
        return terminals.invoke(tool, input, signal);
    }
  };
  return { invoke, close: terminals.close };
}
