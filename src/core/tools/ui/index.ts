/**
 * Package U's UI tools (L08 §5.10 UI group, §5.9, §5.11): `ask_user`, `request_decision`,
 * `update_plan`, `render_block`, `react`, and the agent inputs behind `toolInputs.answer`.
 * The tool declaration shape (`NativeToolSpec`) lives here until the coordinator folds it into
 * `core/tools/ports.ts`.
 */
export {
  createAgentInputs,
  MAX_PENDING_INPUTS,
  type AgentInputsDeps,
  type AgentInputsService,
} from './agent-inputs';
export type { AnswerInput, InputOutcome } from './answer-check';
export { createBlockMedia, type BlockMedia, type BlockMediaDeps } from './block-media';
export {
  DEFAULT_INPUT_EXPIRY,
  settingsExpiry,
  type InputExpiry,
  type RunFacts,
  type SessionEventSink,
} from './deps';
export { askUserTool, requestDecisionTool, type InputToolDeps } from './input-tools';
export { createLinkPreviews, type LinkPreviews } from './link-preview';
export { reactTool, updatePlanTool, type MessageLookup } from './plan-react';
export { renderTargets } from './render-check';
export { renderBlockTool, type RenderBlockDeps } from './render-block';
export {
  classesOf,
  DEFAULT_MAX_RESULT_TOKENS,
  registered,
  type AvailabilityCtx,
  type BlockHandle,
  type NativeToolSpec,
  type RegisteredTool,
  type ToolCtx,
  type ToolResult,
  type ToolView,
} from './spec';
