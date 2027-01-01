import type { ComposerSettings, Message } from '@/domain';
import type { InputOf, Transcript } from '@/services';

export interface OutgoingMessage {
  text: string;
  uploadIds?: InputOf<'sessions.send'>['uploadIds'];
  waveforms?: InputOf<'sessions.send'>['waveforms'];
  transcriptions?: InputOf<'sessions.send'>['transcriptions'];
  replyToId?: string;
  /** Agents mentioned from outside the conversation: each joins with a quiet system line. */
  bringIn?: string[];
}

/** `steer` interrupts the head run (⌘↵); `queue` waits its turn (Enter), L06 §5.3 rule 3. */
export type Delivery = 'queue' | 'steer';

/** A queued run, shown above the composer with the text of the message that started it. */
export interface QueuedMessage {
  /** The run's id: `runs.promote` and `runs.removeQueued` take it. */
  id: string;
  text: string;
  attachmentCount: number;
}

export type ChatPhase = 'idle' | 'thinking' | 'working' | 'streaming';

/** The head run as the composer banner and the status line need it (L06 §4.1, §4.2). */
export interface ChatRun {
  id: string;
  state: Transcript['runs'][string]['state'];
  holdReason?: string;
  holdUntil?: string;
  errorCode?: string;
}

/** `unavailable`: the Core does not serve `messages.list` yet (shown as "Coming soon"). */
export type ChatLoad = 'loading' | 'ready' | 'error' | 'unavailable';

export interface ConversationChat {
  load: ChatLoad;
  /** The Core's id of the conversation (a fixture slug on the web is the screen's id). */
  coreId: string;
  /** The stored transcript the stream builds; the fields below are derived from it. */
  transcript: Transcript;
  messages: Message[];
  phase: ChatPhase;
  /** Agent producing the current reply. */
  activeAgentId?: string;
  streamingId?: string;
  /** The run in front has no message in the chat yet: one row says that its agent is thinking. */
  awaiting: boolean;
  /** The members of the channel read the message, and it is not known yet who answers. */
  listening: boolean;
  /** The agents that answer the same message after the one that is at it, in their order. */
  next: string[];
  /** True while a run is in front of the queue, whatever its state (paused, held, waiting…). */
  busy: boolean;
  run?: ChatRun;
  queue: QueuedMessage[];
  queuePaused: boolean;
  /** Where `sessions.events` resumes: the read point of the page the transcript started from. */
  asOf: Transcript['cursor'];
  /** Older messages exist (`messages.list` `nextCursor`). */
  nextCursor: number | null;
  loadingOlder: boolean;
  draft: string;
  replyToId?: string;
  composer: ComposerSettings;
  /** Agents brought in by an @mention after the conversation loaded. */
  joined: string[];
}

export interface ChatSeed {
  coreId: string;
  transcript: Transcript;
  composer: ComposerSettings;
  nextCursor: number | null;
  queuePaused: boolean;
}
