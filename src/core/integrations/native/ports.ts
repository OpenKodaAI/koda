import type { ConnectorAccount } from '../../knowledge';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type * as z from 'zod';
import type { Clock } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import type { IntegrationCataloguePort, IntegrationIdentity } from '../ports';

export interface NativeDeps {
  scopedPush?: boolean;
  pushBranch?: (input: {
    accountId: string;
    origin: string;
    project: number;
    projectPath?: string | undefined;
    verifyBranch(): Promise<void>;
    repoId: string;
    branch: string;
    sha: string;
    signal: AbortSignal;
  }) => Promise<void>;
  clock: Clock;
  transport: ConnectionTransport;
  catalogue: Pick<IntegrationCataloguePort, 'get'>;
  cliToken?: (binary: 'gh' | 'glab', host: string, signal: AbortSignal) => Promise<string>;
}
export interface ChatFacts {
  list(): { to: string; name: string; lastMessageAt: string; windowOpen: boolean }[];
  /** The WhatsApp Business account, from a signed delivery. Null before the first one. */
  businessId(): string | null;
  windowOpen(to: string): boolean;
}
export interface NativeContext {
  claim?(name: string, args: unknown): void;
  guard?(): void;
  dispose?(): void;
  pushBranch?: NativeDeps['pushBranch'];
  storeBlob?: (input: {
    bytes: Uint8Array;
    name: string;
    mime: string;
    signal: AbortSignal;
  }) => Promise<string>;
  /** A file of the agent, by its path or artifact id, for a tool that sends it. */
  readAttachment?: (
    file: string,
    signal: AbortSignal,
  ) => Promise<{ bytes: Uint8Array; name: string; mime: string }>;
  /** What the chat bridge knows of a WhatsApp account. The vendor lists no conversations. */
  chats?: ChatFacts;
  environmentValue?: (input: {
    origin: string;
    accountId: string;
    teamId: string;
    projectId: string;
    key: string;
    target: 'production' | 'preview';
    formId?: string | undefined;
    signal: AbortSignal;
  }) => Promise<string>;
  integrationId: string;
  accountId: string;
  methodIndex: number;
  token?: string | undefined;
  fields?: Readonly<Record<string, string>> | undefined;
  region?: string | undefined;
  configuredOrigin?: string | undefined;
  signal?: AbortSignal | undefined;
}
export interface NativeIdentity extends IntegrationIdentity {
  expiresAt?: number | undefined;
}
export interface NativeDefinition {
  name: string;
  scope: string;
  classes: ToolClass[];
  input: z.ZodType;
}
export interface NativeResult {
  data: unknown;
  vendorItemId?: string;
}
type Read = ConnectorAccount['fetchFile'];
type Changes = NonNullable<ConnectorAccount['changes']>;
type Browse = ConnectorAccount['browse'];
export interface NativeConnectors {
  browse(ctx: NativeContext, ...args: Parameters<Browse>): ReturnType<Browse>;
  changes(ctx: NativeContext, ...args: Parameters<Changes>): ReturnType<Changes>;
  readFile(ctx: NativeContext, ...args: Parameters<Read>): ReturnType<Read>;
  definitions(integrationId: string): NativeDefinition[];
  execute(ctx: NativeContext, name: string, args: unknown): Promise<NativeResult>;
  identity(ctx: NativeContext): Promise<NativeIdentity>;
  probeApi(ctx: NativeContext): Promise<NativeIdentity>;
  test(ctx: NativeContext): Promise<void>;
  revoke(ctx: NativeContext): Promise<'revoked' | 'manual' | 'cli'>;
  close(): void;
}
