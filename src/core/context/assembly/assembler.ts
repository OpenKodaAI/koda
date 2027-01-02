import { TurnContextRefSchema, type TurnContextRef } from '@koda/contracts/entities/context';
import { blobIdOf, runIdOf } from './refs';
import type { Clock } from '../../kernel';
import { KodaError } from '../../kernel';
import type {
  AgentPrompts,
  AssembledTurn,
  ContextAssembler,
  ContextRun,
  Compactions,
  ContextTools,
  Envelope,
  EnvironmentRead,
  MessagesRead,
  ModelProfiles,
  RunsRead,
  TextRedactor,
  TurnContextStore,
  VisibleClasses,
} from '../ports';
import { KODA_PROMPT_VERSION } from '../prompts/version';
import { familyOfBrand, type CalibrationStore } from '../tokens/calibration';
import { project } from './project';
import { compactionInput } from './compaction-input';
import { resourcesFor, type ContextResources } from './resources';
import { sha256Hex, type EstimateCaches } from '../tokens/estimates';
import type { StepEstimates } from '../tokens/step-estimates';
import { resolveAutoCompact, writeSnapshot } from '../tokens/snapshot-row';
import {
  bufferTokensFor,
  compactionThreshold,
  limitTokensOf,
  outputReserveOf,
} from '../tokens/thresholds';
import type { Db } from '../../db';
import { placeCache } from './cache';
import { checkFits } from './checks';
import { decodeFrozen, encodeFrozen, FROZEN_VERSION, type FrozenDoc } from './frozen';

import { refreshTools, systemSections, toolSections } from './sections';
import { buildPreamble, buildTurnContext, neutraliseDelimiter } from './turn-context';

/**
 * The assembler (L07 §5.1): builds or reads the run's frozen document (sections 1–11 and 13),
 * converts the history, places cache breakpoints, applies the hard checks of §6
 * (`context.prefix_too_large`, `context.window_exceeded`) and writes the `estimate` snapshot.
 */

export interface AssemblerDeps {
  db: Db;
  resources?: ContextResources;
  compactions?: Pick<Compactions, 'beforeCall' | 'project' | 'busy' | 'inspect'>;
  clock: Clock;
  runs: RunsRead;
  agents: AgentPrompts;
  environment: EnvironmentRead;
  tools: ContextTools;
  guardrails: VisibleClasses;
  profiles: ModelProfiles;
  messages: MessagesRead;
  turnContexts: TurnContextStore;
  envelope: Envelope;
  redactor: TextRedactor;
  caches: EstimateCaches;
  calibration: CalibrationStore;
  steps: StepEstimates;
  /** The workspace `timezone` setting (L26 §5.5): `auto` or an IANA zone. */
  timeZone: () => string;
}

const FILE_TOOL_GROUP = 'files';

export function createAssembler(
  deps: AssemblerDeps,
): ContextAssembler & { prepare: ReturnType<typeof compactionInput>['prepare'] } {
  const freeze = async (run: ContextRun, signal?: AbortSignal): Promise<FrozenDoc> => {
    const agent = deps.agents.forAgent(run.agentId);
    if (!agent) throw new KodaError('agent.not_found', { detail: run.agentId });
    const profile = deps.profiles.profileOf(run.modelId)!;
    const resource = await resourcesFor(
      deps.resources,
      run,
      deps.messages,
      profile.maxInput ?? profile.contextWindow,
      deps.envelope,
      signal,
    );
    const defs = deps.tools
      .definitionsFor(run.runId, deps.guardrails.visibleClasses(run.runId), profile.contextWindow)
      .filter((d) => {
        if (d.name === 'knowledge_search' && deps.resources) return resource.knowledge;
        if (['remember', 'forget_memory', 'memory_search'].includes(d.name) && resource.memoryTools)
          return resource.memoryTools.includes(d.name);
        if (d.name === 'skill_search' && resource.skills) return resource.skills.search;
        return true;
      });
    const { tools, deferred } = toolSections(defs);
    if (resource.deferred.count) deferred.push(resource.deferred);
    const fileTools = defs.some((d) => !d.deferred && d.group === FILE_TOOL_GROUP);
    const env = { ...deps.environment.forRun(run) };
    if (run.instructionSource !== 'external' && deps.resources?.projectInstructions)
      env.projectInstructions = deps.resources.projectInstructions(run);
    const redact = (text: string) => deps.redactor.redact(text).text;
    const system = [
      ...systemSections({
        run,
        agent,
        env,
        fileTools,
        skills: !!resource.skills?.skills.length,
        knowledge: resource.knowledge,
      }),
      ...resource.extra,
    ].map((s) => ({
      ...s,
      text: redact(s.text),
    }));
    const preamble = buildPreamble({ run, messages: deps.messages, envelope: deps.envelope });
    const turn = buildTurnContext({
      run,
      now: deps.clock.now(),
      recall: resource.recall,
      snippets: resource.snippets,
      ...(resource.references ? { references: resource.references } : {}),
      ...(resource.done ? { done: resource.done } : {}),
      timeZone: deps.timeZone(),
      machineZone: deps.clock.zone(),
      messages: deps.messages,
      envelope: deps.envelope,
    });
    return {
      v: FROZEN_VERSION,
      promptVersion: KODA_PROMPT_VERSION,
      tools,
      system,
      preamble: preamble === null ? null : redact(preamble),
      turn: redact(turn),
      ...(resource.pins ? { pins: redact(resource.pins) } : {}),
      ...(resource.recall ? { recallTokens: deps.caches.section(redact(resource.recall)) } : {}),
      ...(resource.snippets
        ? { knowledgeTokens: deps.caches.section(redact(resource.snippets)) }
        : {}),
      ...(resource.dropped?.count ? { dropped: resource.dropped } : {}),
      deferred,
    };
  };

  /** The run's document: the stored blob, else a new one written now (the first call). */
  const frozenFor = async (run: ContextRun, signal?: AbortSignal) => {
    const ref = deps.turnContexts.forRun(run.runId);
    if (ref) {
      const bytes = deps.turnContexts.read(ref.blobId);
      const doc = bytes ? decodeFrozen(bytes) : undefined;
      if (doc) return { doc, blobId: ref.blobId, sha256: ref.sha256, fresh: false };
    }
    const bytes = encodeFrozen(await freeze(run, signal));
    const doc = decodeFrozen(bytes);
    if (!doc) throw new KodaError('core.internal', { detail: 'frozen turn context did not parse' });
    const put = await deps.turnContexts.put(run.runId, bytes);
    return { doc, blobId: put.blobId, sha256: put.sha256, fresh: true };
  };

  const turnOf = (runId: string): string | 'missing' | null => {
    const ref = deps.turnContexts.forRun(runId);
    if (!ref) return null;
    const bytes = deps.turnContexts.read(ref.blobId);
    const doc = bytes ? decodeFrozen(bytes) : undefined;
    return doc ? doc.turn : 'missing';
  };

  const { inputFor, prepare } = compactionInput(deps, turnOf);
  async function assemble(
    runId: string,
    stepId: string,
    signal?: AbortSignal,
    overflow = false,
  ): Promise<AssembledTurn> {
    const run = deps.runs.run(runId);
    if (!run) throw new KodaError('run.not_found', { detail: runId });
    const profile = deps.profiles.profileOf(run.modelId);
    if (!profile) throw new KodaError('model.unavailable', { detail: run.modelId });
    const agent = deps.agents.forAgent(run.agentId);
    const frozen = await frozenFor(run, signal);
    const current = frozen.fresh
      ? frozen.doc
      : refreshTools(
          frozen.doc,
          deps.tools.definitionsFor(
            runId,
            deps.guardrails.visibleClasses(runId),
            profile.contextWindow,
          ),
        );
    // Only this run may see the chat window. Frozen documents replay into later turns.
    const group = deps.resources?.groupContext?.(runId);
    const doc = group
      ? {
          ...current,
          turn:
            current.turn +
            '\n' +
            deps.envelope.wrap(
              'group:' + runId,
              neutraliseDelimiter(deps.redactor.redact(group).text),
            ),
        }
      : current;

    const prefixHash = sha256Hex(JSON.stringify({ tools: doc.tools, system: doc.system }));
    const family = familyOfBrand(run.providerBrand);
    const ratio = overflow
      ? deps.calibration.scale(run.modelSlug, family, 1.25)
      : deps.calibration.ratio(run.modelSlug, family);
    const limit = { profile, agentMaxOutputTokens: agent?.maxOutputTokens ?? null };
    const limitTokens = limitTokensOf(limit);
    const autoCompact = resolveAutoCompact(run.autoCompact, agent?.compactPolicy ?? 'auto');
    const bufferTokens = bufferTokensFor(limitTokens, outputReserveOf(limit));
    const threshold = compactionThreshold(limitTokens, bufferTokens, autoCompact);
    const { entries, measure } = await inputFor(run, doc, ratio, signal);
    const view = () => project(deps, doc, run, turnOf, entries, ratio);
    let input = view();
    checkFits({ ...input, limitTokens, totalTokens: 0 });
    if (overflow && (!deps.compactions || threshold === null))
      throw new KodaError('context.window_exceeded');
    if (
      deps.compactions &&
      threshold !== null &&
      (overflow || input.estimateTokens >= threshold || deps.compactions.busy(run.sessionId))
    ) {
      await deps.compactions.beforeCall({
        sessionId: run.sessionId,
        runId,
        entries,
        projected: input.estimateTokens,
        measure,
        trigger: overflow ? 'overflow' : 'auto',
        targetTokens: overflow
          ? Math.floor(0.6 * limitTokens)
          : Math.max(0, threshold - Math.floor(limitTokens * 0.1)),
        ...(signal ? { signal } : {}),
      });
      input = view();
    }
    const { estimateTokens, rawTokens, categories, turnTokens, messages, placement } = input;
    checkFits({ ...input, limitTokens, totalTokens: estimateTokens });
    const cached = placeCache({
      messages,
      placement,
      profile,
      providerBrand: run.providerBrand,
      agentId: run.agentId,
      prefixHash,
    });

    deps.steps.noteInput(stepId, estimateTokens);
    // The ref is validated at the boundary (`blobId` is `BlobIdSchema`, blb_<sha256>).
    const turnContext: TurnContextRef = TurnContextRefSchema.parse({
      runId: runIdOf(run.runId),
      blobId: blobIdOf(frozen.blobId),
      sha256: frozen.sha256,
      tokens: turnTokens,
      categories: input.turnBreakdown,
    });
    writeSnapshot(deps, {
      sessionId: run.sessionId,
      modelId: run.modelId,
      limitTokens,
      autoCompact,
      bufferTokens,
      dropped: doc.dropped,
      categories,
      deferred: doc.deferred,
      source: 'estimate',
      asOfSeq: 0,
    });

    deps.compactions?.inspect(run.sessionId, input.sections);
    return {
      turnContextBlobId: frozen.blobId,
      estimateTokens,
      rawTokens,
      categories,
      fresh: frozen.fresh,
      turnContext,
      request: {
        tools: doc.tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
        messages: cached.messages,
        providerOptions: { ...cached.providerOptions, ...input.native },
        breakpoints: cached.breakpoints,
        prefixHash,
      },
    };
  }
  return {
    prepare,
    assemble,
    overflow: (runId: string, stepId: string, signal: AbortSignal) =>
      assemble(runId, stepId, signal, true),
  };
}
