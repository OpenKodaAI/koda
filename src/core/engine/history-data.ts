import * as z from 'zod';
import { MessageSchema, type MessageEntity } from '@koda/contracts/entities/message';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { ConversationTitleSchema } from '@koda/contracts/entities/conversation';
import { BlobUrlSchema } from '@koda/contracts/entities/uploads';
import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../kernel';
import { splitBlocks } from './messages/append';
import { stillWork } from './messages/still';
import { PAYLOAD_MAX_BYTES } from './log/log';

export const MAX_BLOCKS = 200;
export const MAX_HISTORY_BLOCKS_BYTES = MAX_BLOCKS * (PAYLOAD_MAX_BYTES + 1) + 1;

const history = z.object({
  conversation: z.object({
    id: idSchema('cnv'),
    title: ConversationTitleSchema,
    parentConversationId: idSchema('cnv').optional(),
    forkedFromMessageId: idSchema('msg').optional(),
  }),
  sessions: z.array(z.object({ id: idSchema('ses'), parentSessionId: idSchema('ses').optional() })),
  messages: z.array(
    MessageSchema.extend({ sessionId: idSchema('ses'), ord: z.int().nonnegative().optional() }),
  ),
});

export function invalidHistory(): never {
  throw new KodaError('rpc.invalid_input');
}

/** A message can reference only digests in its own copy set. The scheme itself conveys no access. */
function blobUri(value: string) {
  if (!BlobUrlSchema.safeParse(value).success) invalidHistory();
  const id = value.slice('koda-blob://'.length).split(/[/?]/)[0];
  if (!id) invalidHistory();
  return id;
}

const passive = new Set(['text', 'code', 'stats', 'table', 'chart']);

function staticBlock(b: MessageBlockEntity, ids: Set<string>): MessageBlockEntity {
  if (passive.has(b.type)) return b;
  switch (b.type) {
    case 'file':
      if (b.blobId) ids.add(b.blobId);
      return b;
    case 'audio':
      return checkedAudio(b, ids);
    case 'cards':
      return {
        ...b,
        cards: b.cards.map(({ action: _, ...card }) => {
          checkImage(card.image, ids);
          return card;
        }),
      };
    case 'images':
      for (const image of b.images) checkImage(image.src, ids);
      return b;
    case 'link':
      checkImage(b.image, ids);
      checkImage(b.favicon, ids);
      return b;
    case 'links':
      for (const link of b.links) {
        checkImage(link.image, ids);
        checkImage(link.favicon, ids);
      }
      return b;
    case 'service': {
      // The account is not here, so nothing can be done to an item.
      const { accountId: _, ...card } = b;
      return {
        ...card,
        items: b.items.map(({ actions: _actions, data: _data, ...item }) => {
          checkImage(item.image, ids);
          return item;
        }),
      };
    }
    case 'work':
      return stillWork(b);
    case 'decision':
    case 'form':
      return { type: 'text', markdown: b.title };
    case 'error':
      // What failed is history here: there is no run to try again.
      return { ...b, retryable: false };
    default:
      // A historic control must not resolve an id, navigate a path or authorize an action here.
      return { type: 'code', language: 'json', code: JSON.stringify(b) };
  }
}

function checkedAudio(b: Extract<MessageBlockEntity, { type: 'audio' }>, ids: Set<string>) {
  const src = b.src ? blobUri(b.src) : undefined;
  if (src && b.blobId && src !== b.blobId) invalidHistory();
  const blobId = b.blobId ?? src;
  if (!blobId) return b;
  ids.add(blobId);
  return { ...b, blobId, src: 'koda-blob://' + blobId };
}

function checkImage(src: string | undefined, blobs: Set<string>) {
  if (
    !src ||
    src === 'data:,' ||
    /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(src)
  )
    return;
  blobs.add(blobUri(src));
}

export type OwnerCheck = (
  kind: 'attachment' | 'image_block' | 'audio_block',
  id: string,
  digest: string,
) => boolean;

function attachmentDigests(m: MessageEntity, owns?: OwnerCheck) {
  const refs = new Set<string>();
  for (const [i, file] of (m.attachments ?? []).entries()) {
    if (!file.blobId || (owns && !owns('attachment', m.id + ':' + i, file.blobId)))
      invalidHistory();
    refs.add(file.blobId);
  }
  return refs;
}

function historyBlobs(m: MessageEntity, owns?: OwnerCheck): string[] {
  const attached = attachmentDigests(m, owns);
  const refs = new Set(attached);
  m.blocks = splitBlocks(
    m.blocks.map((block, index) => {
      const required = new Set<string>();
      const result = staticBlock(block, required);
      const kind = block.type === 'audio' ? 'audio_block' : 'image_block';
      for (const digest of required) {
        if (owns && !attached.has(digest) && !owns(kind, m.id + ':' + index, digest))
          invalidHistory();
        refs.add(digest);
      }
      return result;
    }),
  );
  if (m.blocks.length > MAX_BLOCKS) invalidHistory();
  for (const block of m.blocks) {
    // The rows of a group are stored in parts (`appendMessage`).
    const size = block.type === 'work' ? 0 : Buffer.byteLength(JSON.stringify(block));
    if (size > PAYLOAD_MAX_BYTES - 1024) invalidHistory();
    // Markdown embeds can also name a local digest. Require an explicit, inspected owner.
    if (block.type === 'text') {
      for (const match of block.markdown.matchAll(/koda-blob:\/\/(blb_[a-f0-9]{64})/gi)) {
        if (!match[1] || !refs.has(match[1])) invalidHistory();
      }
    }
  }
  return [...refs];
}

function verifySessions(sessions: z.infer<typeof history>['sessions']) {
  const known = new Set<string>(),
    all = new Set(sessions.map((s) => s.id));
  for (const s of sessions) {
    if (s.parentSessionId && all.has(s.parentSessionId) && !known.has(s.parentSessionId))
      invalidHistory();
    known.add(s.id);
  }
  if (known.size !== sessions.length) invalidHistory();
  return known;
}

export function prepareHistory(value: unknown, owns?: OwnerCheck) {
  const parsed = history.safeParse(value);
  if (!parsed.success) invalidHistory();
  const { conversation, sessions } = parsed.data;
  const messages = parsed.data.messages.filter(
    (m) => m.status !== 'deleted' && m.status !== 'superseded' && m.branch !== 'rewound',
  );
  const known = verifySessions(sessions);
  const seen = new Set<string>(),
    ordinals = new Set<number>(),
    blobs = new Set<string>();
  for (const [index, message] of messages.entries()) {
    if (
      message.conversationId !== conversation.id ||
      !known.has(message.sessionId) ||
      seen.has(message.id)
    )
      invalidHistory();
    const ord = message.ord ?? index + 1;
    if (ordinals.has(ord)) invalidHistory();
    if (ord >= Number.MAX_SAFE_INTEGER) invalidHistory();
    message.ord = ord;
    ordinals.add(ord);
    seen.add(message.id);
    for (const id of historyBlobs(message, owns)) blobs.add(id);
  }
  return { conversation, sessions, messages, blobIds: [...blobs] };
}

export type PreparedHistory = ReturnType<typeof prepareHistory>;
