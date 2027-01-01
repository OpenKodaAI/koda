import * as z from 'zod';
import { AccountIdSchema } from '../entities/integrations';
import { McpServerIdSchema } from '../entities/mcp';
import { idSchema } from '../schemas/ids';
import { WaveformSchema } from '../schemas/waveform';

/**
 * Shapes shared by the link of a host (L24b §3.2). Both ends are Cores: nothing here is part of
 * the contract of a client, and the renderer cannot import it. A time that the link owns is in
 * milliseconds, as both databases keep it; a shape of another module keeps the form it has there.
 */
export const LINK_LIMITS = {
  messageBytes: 4 * 1_048_576,
  chunkBytes: 262_144,
  bundleBytes: 4 * 1_048_576,
  callTimeoutMs: 30_000,
  /** A page of `deferred.flush` answers when every write of it has a result (L24b §5.19). */
  flushMsPerCall: 40_000,
  flushPage: 50,
  runsPage: 500,
  eventsPage: 500,
  usagePage: 1_000,
  automationRunsPage: 200,
  fillTtlMs: 30_000,
} as const;

export const Ms = z.int().min(0).max(8_640_000_000_000_000);
export const Count = z.int().min(0);
/**
 * How often somebody has engaged the kill switch on the host itself. It is only there while the last
 * time was not released, and never goes back (L24b §5.26, R5616).
 */
export const SwitchedHereSchema = z.int().min(1);
export const Micro = z.int().min(0);
export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const Text = (max: number) => z.string().max(max);
export const pageOf = (max: number) => z.int().min(1).max(max);
export const Label = z.string().min(1).max(200);
/** JSON of another module. Its owner parses it with the schema of the tool before using it. */
export const OwnedJson = z.json();
export const OkSchema = z.strictObject({ ok: z.literal(true) });

export const BlobIdSchema = z.string().regex(/^blb_[0-9a-f]{64}$/);
export const ChunkSchema = z
  .instanceof(Uint8Array)
  .refine((bytes) => bytes.byteLength <= LINK_LIMITS.chunkBytes);
/** A file of a message. The log does not hold it, so it travels beside the text (R4879). */
export const LinkFileSchema = z.strictObject({
  blobId: BlobIdSchema,
  name: Text(512),
  mime: Text(128),
  sizeBytes: Count,
  width: Count.optional(),
  height: Count.optional(),
  durationMs: Count.optional(),
  pageCount: Count.optional(),
  /** Of a recording: the peaks that its player draws. */
  waveform: WaveformSchema.optional(),
});
export const MESSAGE_FILES = 10;
/** A file that an agent made, as it is when the event that shows it is read (R4909). */
export const LinkArtifactSchema = z.strictObject({
  id: idSchema('art'),
  /** The name of the file, which is also what people see. Its ending says what it is. */
  name: Text(255),
  summary: z.string().max(4_096),
  version: z.int().min(1),
  blobId: BlobIdSchema,
  sizeBytes: Count,
});
/** Names one command, so a repeat after a lost answer changes nothing (R77). */
export const CallIdSchema = z
  .string()
  .min(16)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export const RunRef = idSchema('run');
export const SessionRef = idSchema('ses');
export const AgentRef = idSchema('agt');
/**
 * What the vault of a host is asked for by. Never a value: the reference of a secret, or the name
 * of an integration account, a provider credential, or the git access of a run (L24b §5.10).
 */
/**
 * Whose tool a run calls at the desktop (L24b §5.20): an MCP server, or an account whose
 * integration has no server. The prefix tells them apart.
 */
export const ToolOwnerIdSchema = z.union([McpServerIdSchema, AccountIdSchema]);
export const CredentialRefSchema = z
  .string()
  .max(256)
  .regex(
    /^(?:secret:\/\/sec_[0-9A-HJKMNP-TV-Z]{26}|(?!secret:)[a-z][a-z0-9-]*:[A-Za-z0-9_./:@-]+)$/,
  );
export const CredentialKindSchema = z.enum([
  'provider',
  'integration',
  'git',
  'mcp-env',
  'env',
  'webhook-secret',
  'vault-fill',
]);
/** The one-line reason of a refusal, never the value that caused it. */
export const CodeSchema = z
  .string()
  .max(128)
  .regex(/^[a-z_]+(\.[a-z_]+)+$/);

export type LinkFile = z.infer<typeof LinkFileSchema>;
export type LinkArtifact = z.infer<typeof LinkArtifactSchema>;
