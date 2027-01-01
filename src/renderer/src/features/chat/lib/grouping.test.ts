import type { Message } from '@/domain';
import { dayKind, groupMessages } from './grouping';

const now = new Date('2026-12-10T15:00:00');
const at = (iso: string) => new Date(iso).toISOString();

function msg(
  id: string,
  createdAt: string,
  author: Message['author'],
  extra: Partial<Message> = {},
): Message {
  return { id, conversationId: 'c', author, createdAt: at(createdAt), blocks: [], ...extra };
}

const nova = { kind: 'agent', agentId: 'nova' } as const;
const rune = { kind: 'agent', agentId: 'rune' } as const;
const me = { kind: 'user' } as const;

describe('groupMessages', () => {
  it('collapses consecutive messages from one author within five minutes', () => {
    const items = groupMessages(
      [
        msg('1', '2026-12-10T10:00:00', nova),
        msg('2', '2026-12-10T10:04:00', nova),
        msg('3', '2026-12-10T10:10:00', nova),
      ],
      now,
    );
    const groups = items.filter((item) => item.kind === 'group');
    expect(groups.map((g) => g.messages.map((m) => m.id))).toEqual([['1', '2'], ['3']]);
  });

  it('starts a new group when the author changes or a message is a reply', () => {
    const items = groupMessages(
      [
        msg('1', '2026-12-10T10:00:00', nova),
        msg('2', '2026-12-10T10:01:00', rune),
        msg('3', '2026-12-10T10:01:30', rune, { replyToId: '1' }),
        msg('4', '2026-12-10T10:02:00', me),
      ],
      now,
    );
    expect(items.filter((item) => item.kind === 'group')).toHaveLength(4);
  });

  it('inserts day separators labelled today / yesterday / earlier', () => {
    const items = groupMessages(
      [
        msg('1', '2026-12-07T09:00:00', me),
        msg('2', '2026-12-09T23:12:00', nova),
        msg('3', '2026-12-10T08:00:00', nova),
      ],
      now,
    );
    const days = items.flatMap((item) => (item.kind === 'day' ? [item.day] : []));
    expect(days).toEqual(['earlier', 'yesterday', 'today']);
    // A day separator always breaks the group even for the same author.
    expect(items.filter((item) => item.kind === 'group')).toHaveLength(3);
  });

  it('folds a rewind across dates into one row between two current groups', () => {
    const items = groupMessages(
      [
        msg('1', '2026-12-09T23:58:00', me),
        msg('2', '2026-12-09T23:59:00', me, { branch: 'rewound' }),
        msg('3', '2026-12-10T00:00:00', nova, { branch: 'rewound' }),
        msg('4', '2026-12-10T00:01:00', nova),
      ],
      now,
    );
    expect(items.map((item) => item.kind)).toEqual(['day', 'group', 'rewound', 'day', 'group']);
    expect(items[2]).toMatchObject({ messages: [{ id: '2' }, { id: '3' }] });
  });

  it('dayKind handles the boundary just after midnight', () => {
    expect(dayKind(at('2026-12-09T23:59:00'), new Date('2026-12-10T00:01:00'))).toBe('yesterday');
    expect(dayKind(at('2026-12-10T00:00:30'), new Date('2026-12-10T00:01:00'))).toBe('today');
  });
});
