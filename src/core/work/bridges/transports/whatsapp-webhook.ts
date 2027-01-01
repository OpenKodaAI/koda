import * as z from 'zod';
import type { ChatFile, ChatMessage, Cursor } from '../ports';
import { BUSINESS } from './whatsapp';

/** The messages of one signed WhatsApp delivery (L18 §5.14). Receipts and statuses say nothing. */

const Text = z.string();
const Media = z.looseObject({
  id: Text.max(256),
  mime_type: Text.optional(),
  caption: Text.optional(),
  filename: Text.optional(),
  voice: z.boolean().optional(),
});
const Message = z.looseObject({
  from: Text,
  id: Text,
  group_id: Text.optional(),
  timestamp: z.coerce.number().int().positive(),
  text: z.looseObject({ body: Text }).optional(),
  button: z.looseObject({ text: Text }).optional(),
  image: Media.optional(),
  document: Media.optional(),
  audio: Media.optional(),
  video: Media.optional(),
});
const Value = z.looseObject({
  metadata: z.looseObject({ phone_number_id: Text }),
  contacts: z
    .array(z.looseObject({ wa_id: Text, profile: z.looseObject({ name: Text }).optional() }))
    .optional(),
  messages: z.array(z.unknown()).optional(),
});
const Delivery = z.looseObject({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.looseObject({
      id: Text.max(128),
      changes: z.array(z.looseObject({ field: Text, value: z.unknown() })),
    }),
  ),
});

const EXTENSION: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'video/mp4': '.mp4',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
};

function filesOf({ image, document, audio, video }: z.infer<typeof Message>): ChatFile[] {
  const named = { photo: image, file: document, audio, video };
  return Object.entries(named).flatMap(([kind, media]) => {
    if (!media) return [];
    const mime = media.mime_type?.split(';', 1)[0] ?? '';
    const voice = media.voice === true;
    const name = media.filename ?? `${voice ? 'voice' : kind}${EXTENSION[mime] ?? ''}`;
    return [{ ref: media.id, name, size: null, voice }];
  });
}

/** Only what was sent to this account's own number. */
export function readDelivery(
  body: unknown,
  phoneNumberId: string,
): { messages: ChatMessage[]; cursors: Cursor[] } {
  const messages: ChatMessage[] = [];
  const cursors: Cursor[] = [];
  for (const { id: business, changes } of Delivery.safeParse(body).data?.entry ?? [])
    for (const { field, value: raw } of changes) {
      const value = Value.safeParse(raw).data;
      if (field !== 'messages' || value?.metadata.phone_number_id !== phoneNumberId) continue;
      cursors.push({ channel: BUSINESS, position: business });
      const names = new Map(value.contacts?.map((one) => [one.wa_id, one.profile?.name]));
      for (const one of value.messages ?? []) {
        const { data } = Message.safeParse(one);
        if (!data) continue;
        const media = data.image ?? data.document ?? data.video;
        messages.push({
          chatId: data.group_id ?? data.from,
          messageId: data.id,
          senderId: data.from,
          senderName: names.get(data.from) ?? '',
          group: data.group_id !== undefined,
          text: data.text?.body ?? data.button?.text ?? media?.caption ?? '',
          files: filesOf(data),
          sentAt: data.timestamp * 1_000,
        });
      }
    }
  return { messages, cursors };
}
