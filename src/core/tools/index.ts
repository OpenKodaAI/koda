/**
 * Tools (L08): the registry, the call pipeline, truncation and the untrusted envelope, T's native
 * groups (`files`, `shell`, `meta`), background jobs and the RPC facade.
 */
export type * from './ports';
export { forgeBlock } from './forge/blocks';
export { bindImage as bindToolImage, type ToolImageRequest } from './files/media';
export { imageMime } from './ui/image-size';
export { htmlToMarkdown } from './web/html';
export type { ContextToolDeps } from './context/ports';
export { workBlock } from './work/blocks';
export type { WorkTool, WorkTools } from './work/catalogue';
export {
  WORK_TOOL_LIMITS,
  workToolInputs,
  type WorkToolInputs,
  type WorkToolName,
} from './work/inputs';
// Package U: web, UI and secret tools, agent inputs (`tools/{web,ui,secret}`).
export * from './ui';
export * from './web';
export * from './secret';
export {
  createToolsModule,
  type PipelinePorts,
  type ToolsModule,
  type ToolsModuleDeps,
} from './module';
export type { ToolsFacade } from './facade';
export type { Pipeline } from './pipeline/pipeline';
export { recoverModelResult } from './pipeline/stored-result';
export type { Registry, RegistryDeps, ExposureCtx } from './registry/registry';
export {
  defineTool,
  DEFAULT_MAX_RESULT_TOKENS,
  GROUP_TIMEOUTS,
  type AnyToolSpec,
  type AvailabilityCtx,
  type Recheck,
  type ToolCtx,
  type ToolResult,
  type ToolSpec,
  type UntrustedMark,
  type ViewKind,
} from './registry/spec';
export { nativeDefinitionRow } from './registry/sync';
export { effectiveClasses, sortClasses } from './registry/effective';
export { normaliseToolName, estimateTokens, sha256 as toolDigest } from './registry/definition';
export {
  canonicalJson,
  insertCall,
  endCall,
  event as toolCallEvent,
  setStatus as setCallStatus,
} from './pipeline/calls';
export { prepareHostCall } from './pipeline/from-host';
export { markUnknown } from './pipeline/conclude';
export { UpdatePlanInputSchema } from './ui/plan-react';
export { wrapUntrusted, envelopeId } from './envelope/envelope';
export { stripAnsi } from './truncate/truncate';
export { unknownSetOf, outcomeUnknownOptions } from './pipeline/unknown';
export {
  toolCallRow,
  rowStatus,
  workBlocks,
  type ToolCallRowInput,
  type ToolCallRowView,
  type WorkBlockView,
  type WorkItem,
} from './meta/view';
export { specFromFixture, type FixtureToolData } from './meta/fixture';
export { FIXTURE_TOOL_DATA } from './meta/fixture-tools';
