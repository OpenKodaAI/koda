import { SlashCommandSchema, type SlashCommandEntity } from '@koda/contracts/entities/context';
import type { RuntimeKind } from '@koda/contracts/entities/runtime';
import { KodaError } from '../kernel';
import type { ContextFacade, ConversationsRead } from './ports';

/** Native compaction is built in. CLI adapters advertise support per runtime (L07 §5.10). */

interface CommandRow {
  id: string;
  /** Runtimes that support it; `all` for every runtime (L07 §5.10 "Runtimes"). */
  runtimes: 'all' | readonly RuntimeKind[];
}

const COMMANDS: readonly CommandRow[] = [
  { id: 'clear', runtimes: 'all' },
  { id: 'compact', runtimes: ['native'] },
  { id: 'remember', runtimes: 'all' },
  { id: 'model', runtimes: 'all' },
  { id: 'fork', runtimes: 'all' },
  { id: 'plan', runtimes: 'all' },
  { id: 'export', runtimes: 'all' },
  { id: 'help', runtimes: 'all' },
];

const reserved = new Set([...COMMANDS.map((c) => c.id), 'review', 'task']);
export function isSkillCommand(name: string) {
  return !reserved.has(name);
}

export function slashCommandsFor(runtime: RuntimeKind, compact = false): SlashCommandEntity[] {
  return COMMANDS.filter(
    (c) => c.runtimes === 'all' || c.runtimes.includes(runtime) || (compact && c.id === 'compact'),
  ).map((c) =>
    SlashCommandSchema.parse({ id: c.id, name: `/${c.id}`, description: `chat.slash.${c.id}` }),
  );
}

export function createSlashCommands(deps: {
  conversations: ConversationsRead;
  supportsCompact?: (runtime: RuntimeKind, sessionId?: string) => boolean;
}): ContextFacade {
  return {
    slashCommands({ conversationId }) {
      const conversation = deps.conversations.get(conversationId);
      if (!conversation) throw new KodaError('conversation.not_found', { detail: conversationId });
      const builtins = slashCommandsFor(
        conversation.runtime,
        deps.supportsCompact?.(conversation.runtime, conversation.sessionId),
      );
      if (conversation.runtime !== 'native' && !conversation.skillsSynced) return builtins;
      for (const { id, name, description } of conversation.skills ?? []) {
        if (!isSkillCommand(name)) continue;
        const preview = description.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
        builtins.push(SlashCommandSchema.parse({ id, name: '/' + name, description: preview }));
      }
      return builtins;
    },
  };
}
