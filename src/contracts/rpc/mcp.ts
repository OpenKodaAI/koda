import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { IntegrationIdSchema } from '../entities/agent-parts';
import {
  ConnectionFlowIdSchema as flowId,
  ConnectionFlowSchema,
  McpAuthEventSchema,
  McpLogItemSchema,
  McpRuntimeEventSchema,
} from '../entities/connection-flows';
import { AccountIdSchema } from '../entities/integrations';
import {
  McpServerIdSchema as id,
  McpToolNameSchema as name,
  McpServerViewSchema,
  McpServerDetailsSchema,
  McpRuntimeViewSchema,
  McpRuntimeKindSchema as kind,
  McpToolListSchema,
  McpDraftSchema,
  McpPatchSchema,
  McpImportCandidateSchema,
  McpRegistryEntrySchema,
  McpScopeSchema,
  McpToolViewSchema,
  McpConsentSummarySchema,
} from '../entities/mcp';
import { SessionIdSchema } from '../entities/session';
import { ToolClassSchema } from '../entities/tool';
import { UploadRefSchema } from '../entities/uploads';
import { BlobIdSchema } from '../entities/storage';
import { Sha256Schema } from '../entities/uploads';
import { SecureFormIdSchema } from '../entities/vault';
import { KodaErrorSchema } from '../schemas/error';
import { idSchema } from '../schemas/ids';
import {
  commandInput,
  commandResult,
  CursorSchema,
  OkResultSchema,
  page,
  StreamIdSchema,
  streamFrame,
} from './common';

const serverId = id;
const frameToken = z.string().min(1).max(256);
const toolsHash = Sha256Schema;
const enabled = z.boolean();
const streamId = StreamIdSchema.optional();
const cursor = CursorSchema.optional();
const sequence = z.int().nonnegative();
const uri = z.string().min(1).max(8192);
const server = commandResult(McpServerViewSchema);
const control = oc.input(commandInput({ id })).output(server);
const flow = oc.input(commandInput({ flowId })).output(OkResultSchema);
const jobId = idSchema('job');
const value = z.record(z.string(), z.json());
const mimeType = z.string().min(1).max(256);
const resources = z.strictObject({
  uri,
  name: z.string(),
  mimeType,
  size: z.int().nonnegative().optional(),
});
const prompts = z.strictObject({
  name,
  title: z.string(),
  arguments: z.array(
    z.strictObject({
      name,
      description: z.string().optional(),
      required: z.boolean().optional(),
    }),
  ),
});
const testResult = z.union([
  z.strictObject({
    needsConsent: z.literal(true),
    consentSummary: McpConsentSummarySchema,
    configHash: Sha256Schema,
  }),
  z.strictObject({
    ok: z.literal(true),
    tools: z.array(z.strictObject({ name, description: z.string() })),
    latencyMs: z.number().nonnegative(),
    protocolVersion: z.string(),
  }),
  z.strictObject({ ok: z.literal(false), error: KodaErrorSchema, logTail: z.array(z.string()) }),
]);
const candidate = z.strictObject({
  id: z.string().min(1).max(128),
  include: z.boolean(),
  importSecrets: z.boolean(),
  pinVersion: z.string().min(1).max(200).optional(),
  secretArgs: z.array(z.int().nonnegative()).max(512).optional(),
});
export const mcpContract = {
  listServers: oc
    .input(
      z.strictObject({
        scope: McpScopeSchema.optional(),
        cursor,
        limit: z.int().min(1).max(100).optional(),
      }),
    )
    .output(page(McpServerViewSchema, 100)),
  getServer: oc.input(z.strictObject({ id })).output(McpServerDetailsSchema),
  listTools: oc.input(z.strictObject({ serverId })).output(McpToolListSchema),
  listResources: oc.input(z.strictObject({ serverId, cursor })).output(page(resources)),
  listPrompts: oc.input(z.strictObject({ serverId })).output(z.array(prompts)),
  searchRegistry: oc
    .input(z.strictObject({ query: z.string().max(256), cursor }))
    .output(page(McpRegistryEntrySchema, 30).extend({ ageMs: z.int().nonnegative() })),
  scanImports: oc.input(z.strictObject({})).output(z.array(McpImportCandidateSchema).max(200)),
  listRuntimes: oc.input(z.strictObject({})).output(z.array(McpRuntimeViewSchema).max(2)),
  createServer: oc.input(commandInput(McpDraftSchema.shape)).output(server),
  updateServer: oc
    .input(commandInput({ id, patch: McpPatchSchema, expectedConfigHash: Sha256Schema.optional() }))
    .output(server),
  removeServer: oc.input(commandInput({ id })).output(OkResultSchema),
  consent: oc.input(commandInput({ id, configHash: Sha256Schema })).output(server),
  previewTools: oc.input(commandInput({ id })).output(commandResult(McpToolListSchema)),
  setEnabled: oc
    .input(commandInput({ id, enabled, toolsHash: toolsHash.optional() }))
    .output(server),
  start: control,
  stop: control,
  restart: control,
  testDraft: oc
    .input(commandInput({ draft: McpDraftSchema, confirmedHash: Sha256Schema.optional() }))
    .output(commandResult(testResult)),
  reviewTools: oc
    .input(
      commandInput({
        serverId,
        toolsHash,
        approve: z.array(name),
        reject: z.array(name),
        raise: z
          .array(z.strictObject({ name, classes: z.array(ToolClassSchema).min(1).max(9) }))
          .max(200)
          .optional(),
      }),
    )
    .output(commandResult(McpToolListSchema)),
  setToolEnabled: oc
    .input(commandInput({ serverId, name, enabled }))
    .output(commandResult(McpToolViewSchema)),
  startAuth: oc
    .input(
      z.union([
        commandInput({ serverId }),
        commandInput({
          accountDraft: z.strictObject({
            integrationId: IntegrationIdSchema,
            accountId: AccountIdSchema.optional(),
          }),
        }),
      ]),
    )
    .output(commandResult(ConnectionFlowSchema)),
  confirmAuthIssuer: flow,
  provideAuthClient: oc
    .input(
      commandInput({
        flowId,
        clientId: z.string().min(1).max(2048),
        secretFormId: SecureFormIdSchema.optional(),
      }),
    )
    .output(OkResultSchema),
  cancelAuth: flow,
  readResource: oc
    .input(commandInput({ serverId, uri, sessionId: SessionIdSchema.optional() }))
    .output(
      commandResult(
        z.strictObject({
          blobId: BlobIdSchema.optional(),
          upload: UploadRefSchema.optional(),
          text: z.string().optional(),
          mimeType,
        }),
      ),
    ),
  getPrompt: oc
    .input(commandInput({ serverId, name, args: z.record(z.string(), z.string()) }))
    .output(
      commandResult(
        z.strictObject({
          messages: z.array(
            z.strictObject({ role: z.enum(['user', 'assistant']), content: value }),
          ),
        }),
      ),
    ),
  applyImport: oc
    .input(commandInput({ candidates: z.array(candidate).max(200) }))
    .output(commandResult(z.array(McpServerViewSchema).max(100))),
  respondElicitation: oc
    .input(
      commandInput({
        id: idSchema('eli'),
        action: z.enum(['accept', 'decline', 'cancel']),
        values: value.optional(),
      }),
    )
    .output(OkResultSchema),
  appAvailable: oc
    .input(z.strictObject({ frameToken }))
    .output(z.strictObject({ available: z.boolean() })),
  appToolCall: oc
    .input(
      commandInput({
        frameToken,
        tool: name,
        args: value,
        gestureToken: z.string().max(256).optional(),
      }),
    )
    .output(commandResult(value)),
  installRuntime: oc.input(commandInput({ kind })).output(commandResult(z.strictObject({ jobId }))),
  removeRuntime: oc
    .input(commandInput({ kind }))
    .output(commandResult(z.strictObject({ ok: z.literal(true), stoppedServers: z.array(id) }))),
  logs: oc
    .input(z.strictObject({ serverId, after: sequence.optional(), streamId }))
    .output(eventIterator(streamFrame(McpLogItemSchema, sequence))),
  authFlow: oc
    .input(z.strictObject({ flowId, streamId }))
    .output(eventIterator(streamFrame(McpAuthEventSchema, sequence))),
  runtimeJob: oc
    .input(z.strictObject({ jobId, streamId }))
    .output(eventIterator(streamFrame(McpRuntimeEventSchema, sequence))),
};
