import type { Clock, Logger } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type { ToolCtx } from '../../tools';
import type { BrowserPages } from '../browser/ports';
import type {
  ActionFacts,
  ActionPicture,
  ComputerActor,
  ComputerSessions,
  DownloadSink,
  VaultFill,
} from '../ports';
import type { ComputerKind } from '@koda/contracts/views/computer';

/** A file that the run may read, for the file field of a page. */
export interface UploadFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export interface UploadFiles {
  /** A file of the output folder of the agent. A link that leaves the folder is refused. */
  artifact(ctx: ToolCtx, artifactId: string, maxBytes: number): Promise<UploadFile>;
  /** A file that somebody attached to a message of this conversation. */
  attachment(
    ctx: ToolCtx,
    at: { messageId: string; ord: number },
    maxBytes: number,
  ): Promise<UploadFile>;
}

/** What the tools of L23 §3.2 need. */
export interface ComputerToolDeps {
  clock: Clock;
  logger: Logger;
  platform: NodeJS.Platform;
  sessions: Pick<ComputerSessions, 'open' | 'act' | 'takeOver' | 'live' | 'denied'>;
  facts: ActionFacts;
  /** Holds the run while every browser or the screen is taken (R4498). */
  queue: {
    run<T>(
      runId: string,
      kind: ComputerKind,
      signal: AbortSignal,
      work: () => Promise<T>,
    ): Promise<T>;
  };
  pages: BrowserPages;
  vault: VaultFill;
  redactor: Pick<SecretRedactor, 'redact' | 'release'>;
  downloads: DownloadSink;
  uploads: UploadFiles;
  actorOf(runId: string): ComputerActor;
  /** Makes the picture a part of the result that the model reads (L08 §5.10). */
  showPicture(ctx: ToolCtx, picture: ActionPicture): Promise<void>;
  markdown(html: string): string;
  /** The person answered the question of this call with "Allow for this session". */
  sessionAnswer(stepId: string): boolean;
  /** The browser has no window, so the person uses the page in Koda. */
  /** Whether the browser of this run has no window: the one that runs, not the setting. */
  headless(runId: string): boolean;
  /** How long a program gets before the picture after an action. */
  settleMs: number;
  /** `runId`: absent, it is about this computer and no run. */
  enabled(kind: ComputerKind, runId?: string): boolean;
  /** The largest file of L14 in both directions. */
  maxFileBytes: number;
}
