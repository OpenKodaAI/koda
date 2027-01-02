import type { ActionRule, ServiceCards } from '../ports';

/** Mail and chats. */

const sent = { kind: 'message', outcome: 'sent' } as const;
/** Koda sends at most one message of this size to a chat. */
const short = (text: string, max: number) => (text.length <= max ? text : null);

const gmailReply: ActionRule = {
  action: 'reply',
  tool: 'reply',
  args: ({ title, data }, body) =>
    data['replyTo'] && data['threadId'] && data['messageId']
      ? {
          to: [data['replyTo']],
          subject: /^re:/i.test(title) ? title : `Re: ${title}`,
          body,
          threadId: data['threadId'],
          messageId: data['messageId'],
        }
      : null,
};

const addresses = (value: string | undefined) =>
  value ? (JSON.parse(value) as string[]) : undefined;

export const messages: Readonly<Record<string, ServiceCards>> = {
  gmail: {
    tools: {
      search_threads: {
        kind: 'message',
        list: ['threads'],
        data: {
          threadId: ['id'],
          messageId: ['messageId'],
          replyTo: ['replyTo'],
        },
        page: ({ ref }) => `https://mail.google.com/mail/#all/${ref}`,
      },
      read_message: {
        kind: 'message',
        paths: { title: ['subject'], ref: ['threadId'] },
        data: { threadId: ['threadId'], messageId: ['messageId'], replyTo: ['replyTo'] },
        page: ({ ref }) => `https://mail.google.com/mail/#all/${ref}`,
      },
      create_draft: {
        kind: 'message',
        outcome: 'created',
        data: {
          to: ['args.to'],
          cc: ['args.cc'],
          bcc: ['args.bcc'],
          body: ['args.body'],
        },
        page: () => 'https://mail.google.com/mail/#drafts',
      },
      send_draft: sent,
      reply: sent,
      archive: { kind: 'message', outcome: 'changed' },
    },
    actions: {
      message: [
        gmailReply,
        {
          action: 'send',
          tool: 'send_draft',
          args: ({ ref, title, data }) =>
            data['to'] && data['body']
              ? {
                  draftId: ref,
                  to: addresses(data['to']),
                  ...(data['cc'] ? { cc: addresses(data['cc']) } : {}),
                  ...(data['bcc'] ? { bcc: addresses(data['bcc']) } : {}),
                  subject: title,
                  body: data['body'],
                }
              : null,
        },
        {
          action: 'archive',
          tool: 'archive',
          args: ({ data }) => (data['threadId'] ? { threadId: data['threadId'] } : null),
        },
      ],
    },
  },
  slack: {
    pages: ['.slack.com'],
    tools: {
      slack_read_channel: {
        kind: 'message',
        list: ['messages'],
        paths: { ref: ['ts'], from: ['user_name', 'username', 'user'], at: ['ts'] },
        args: { place: ['channel_name'] },
        data: { channel: ['args.channel_id', 'args.channel'] },
      },
      messages_history: {
        kind: 'message',
        list: ['messages'],
        paths: { ref: ['ts'], from: ['user_name', 'username', 'user'], at: ['ts'] },
        data: { channel: ['args.channel', 'args.channel_id'] },
      },
      slack_read_dm: {
        kind: 'message',
        list: ['messages'],
        paths: { ref: ['ts'], from: ['user_name', 'username', 'user'], at: ['ts'] },
        data: { channel: ['args.channel_id', 'args.channel'] },
      },
      slack_search_public: {
        kind: 'message',
        list: ['messages.matches', 'messages'],
        paths: { ref: ['ts'], from: ['username', 'user'], at: ['ts'] },
        data: { channel: ['channel.id', 'channel_id'] },
      },
      slack_send_message: {
        ...sent,
        paths: { url: ['message_link', 'permalink'] },
        args: { text: ['message', 'text'], title: ['message', 'text'] },
      },
      chat_postMessage: { ...sent, args: { text: ['text'], title: ['text'] } },
    },
    actions: {
      message: [
        {
          action: 'reply',
          tool: 'slack_send_message',
          args: ({ ref, data }, message) =>
            data['channel'] ? { channel_id: data['channel'], message, thread_ts: ref } : null,
        },
        {
          action: 'reply',
          tool: 'chat_postMessage',
          args: ({ ref, data }, text) =>
            data['channel'] ? { channel: data['channel'], text, thread_ts: ref } : null,
        },
      ],
    },
  },
  discord: {
    pictures: ['cdn.discordapp.com', 'media.discordapp.net'],
    tools: {
      read_messages: {
        kind: 'message',
        paths: {
          from: ['author.global_name', 'author.username'],
          image: ['attachments[].url'],
        },
        data: { channel: ['args.channel'] },
      },
      list_guilds: {
        kind: 'resource',
        page: ({ ref }) => `https://discord.com/channels/${ref}`,
      },
      list_channels: {
        kind: 'resource',
        page: ({ ref, args }) =>
          typeof args['guild_id'] === 'string'
            ? `https://discord.com/channels/${args['guild_id']}/${ref}`
            : undefined,
      },
      send_message: { ...sent, args: { text: ['content'], title: ['content'] } },
      reply: { ...sent, args: { text: ['content'], title: ['content'] } },
    },
    actions: {
      message: [
        {
          action: 'reply',
          tool: 'reply',
          args: ({ data }, text) =>
            data['channel'] && short(text, 2_000)
              ? { channel_id: data['channel'], content: text }
              : null,
        },
      ],
    },
  },
  telegram: { tools: { send_message: sent, reply: sent, reply_group: sent } },
  whatsapp: {
    tools: {
      list_conversations: {
        kind: 'contact',
        paths: { ref: ['to'], phone: ['to'], at: ['lastMessageAt'] },
        data: { open: ['openWindow'] },
      },
      send_text: sent,
      send_template: { ...sent, args: { title: ['name'] } },
    },
    actions: {
      contact: [
        {
          action: 'reply',
          tool: 'send_text',
          args: ({ ref }, text) => (short(text, 4_096) ? { to: ref, text } : null),
        },
      ],
    },
  },
  intercom: {
    tools: {
      search_conversations: {
        kind: 'message',
        paths: {
          title: ['title', 'source.subject'],
          text: ['source.body'],
          from: ['source.author.name', 'source.author.email'],
        },
      },
      search_contacts: { kind: 'contact' },
      search_articles: { kind: 'page', list: ['data.articles'] },
      reply: { ...sent, args: { text: ['body'], title: ['body'] } },
      add_note: {
        kind: 'message',
        outcome: 'created',
        args: { text: ['body'], title: ['body'] },
      },
    },
    actions: {
      message: [
        {
          action: 'reply',
          tool: 'reply',
          args: ({ ref }, body) => ({ conversation_id: ref, body }),
        },
        {
          action: 'note',
          tool: 'add_note',
          args: ({ ref }, body) => ({ conversation_id: ref, body }),
        },
      ],
    },
  },
};
