import type { Db } from '../../db';
import type { ToolCallRequest, ToolGuardrails } from '../ports';
import type { Registry } from '../registry/registry';
import type { SecretRedactor } from '../../secrets';
import { KodaError, type Clock } from '../../kernel';
import type { PreparedCall, RejectedCall } from '../pipeline/prepare';
import { connectedOutput } from './connected-schema';
import { createRunUrls } from './run-urls';
import { WebSearchInputSchema, type SearchResult } from './web-search';

export function connectedCall(
  deps: { db: Db; redactor: SecretRedactor; guardrails: ToolGuardrails; registry: Registry },
  call: ToolCallRequest,
  prepared: PreparedCall,
  clock: Clock,
): PreparedCall | RejectedCall {
  const port = prepared.spec.connectedSearch;
  const route = port?.resolve(call);
  if (!port || !route) return prepared;
  const args = route.input.args(call.args);
  const reject = (errorCode: RejectedCall['errorCode']): RejectedCall => ({
    kind: 'rejected',
    errorCode,
    modelText: 'Error ' + errorCode,
    argsJson: prepared.argsJson,
    argsDigest: prepared.argsDigest,
  });
  if (!args) return reject('tool.invalid_input');
  const aliasAllowed = () =>
    deps.registry.enabled(call.toolName) &&
    deps.guardrails.decide({
      runId: call.runId,
      agentId: call.agentId,
      sessionId: call.sessionId,
      stepId: call.stepId,
      toolName: call.toolName,
      classes: deps.registry.effectiveFor(call.toolName, ['read', 'network']),
      args,
      argsDigest: prepared.argsDigest,
    }).decision === 'allow';
  if (!aliasAllowed()) return reject('tool.unavailable');
  const { max_results: limit } = WebSearchInputSchema.parse(call.args);
  let results: SearchResult[] = [];
  return {
    ...prepared,
    canonicalArgs: args,
    facts: { ...prepared.facts, externalRead: route.source === 'external' },
    spec: {
      ...prepared.spec,
      name: route.candidate.name,
      async execute(_input, ctx) {
        if (!aliasAllowed()) throw new KodaError('guardrail.denied');
        const raw = await port.execute(call, args, ctx);
        results = connectedOutput(raw, limit, deps.redactor);
        return { output: { results }, untrusted: { source: 'web_search', origin: null } };
      },
    },
    onFinish(tx) {
      createRunUrls({ db: deps.db, redactor: deps.redactor, clock }).record(
        tx,
        route.root,
        results.map((item) => item.url),
        'search',
      );
    },
  };
}
