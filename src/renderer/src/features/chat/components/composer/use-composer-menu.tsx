import { AtSign, FileCode2, Slash, Users } from 'lucide-react';
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import {
  applyEntry,
  detectTrigger,
  filterEntries,
  groupEntries,
  type ComposerTrigger,
  type ReferenceKind,
} from '../model';
import { commandIcon } from '../../lib/command-icons';
import { useChat } from '../chat-context';
import { ReferenceIcon } from '../mention/ReferenceIcon';
import { roleLabel } from '@/shared/lib/role-label';

export interface ComposerMenuEntry {
  id: string;
  value: string;
  label: string;
  description?: string;
  keywords?: string;
  icon: ReactNode;
  group: string;
}

const iconClass = 'size-4 text-fg-muted';
/** Of each group, before a letter is typed and after it. */
const FIRST_MENTIONS = 4;
const MAX_MENTIONS = 8;
const KINDS: readonly ReferenceKind[] = ['integration', 'server', 'task', 'knowledge'];

/** Builds and drives the @ mention and / command menus for the composer text. */
export function useComposerMenu(text: string, caret: number) {
  const { t } = useTranslation('chat');
  const { conversation, lead, members, agents, references, commands, files } = useChat();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState({ key: '', index: 0 });

  const trigger = detectTrigger(text, caret);
  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}` : null;
  const open = trigger !== null && triggerKey !== dismissed;

  const all = useMemo<ComposerMenuEntry[]>(() => {
    if (!trigger) return [];
    if (trigger.kind === 'command') {
      return commands.map((command) => {
        const Icon = commandIcon(command.name);
        // Built-in commands have a translated description; custom ones keep their own.
        const description = t(`menu.builtIn.${command.id}`, { defaultValue: command.description });
        return {
          id: `cmd-${command.id}`,
          value: command.name,
          label: `/${command.name}`,
          description,
          keywords: `${description} ${command.description}`,
          icon: <Icon strokeWidth={1.75} className={iconClass} />,
          group: t('menu.commands'),
        };
      });
    }
    const memberIds = new Set(members.map((agent) => agent.id));
    // In a direct chat the agent you are talking to needs no mention.
    const inChat = conversation.kind === 'dm' ? members.slice(1) : members;
    const ordered = [...inChat, ...agents.filter((agent) => !memberIds.has(agent.id))];
    const entries: ComposerMenuEntry[] = [];
    if (conversation.kind === 'channel') {
      entries.push({
        id: 'everyone',
        value: 'everyone',
        label: '@everyone',
        description: t('menu.everyone'),
        icon: <Users strokeWidth={1.75} className={iconClass} />,
        group: t('menu.agents'),
      });
    }
    for (const agent of ordered) {
      const member = memberIds.has(agent.id);
      entries.push({
        id: `agent-${agent.id}`,
        value: agent.name,
        label: agent.name,
        description: roleLabel(agent.role),
        keywords: `${agent.role} ${agent.description}`,
        icon: (
          <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} label={null} />
        ),
        group: member ? t('menu.agents') : t('menu.bringIn'),
      });
    }
    for (const kind of KINDS) {
      for (const one of references) {
        if (one.reference !== kind || !one.offered) continue;
        const detail =
          one.blocked && lead ? t('menu.noAccess', { name: lead.name }) : (one.detail ?? '');
        entries.push({
          ...{ id: one.id, value: one.name, label: one.label ?? one.name, description: detail },
          keywords: one.label ?? one.detail ?? '',
          icon: (
            <span className="text-fg-muted">
              <ReferenceIcon reference={one} size={16} />
            </span>
          ),
          group: t(`menu.${kind}`),
        });
      }
    }
    for (const path of files) {
      entries.push({
        id: `file-${path}`,
        value: path,
        label: path.split('/').at(-1) ?? path,
        description: path,
        icon: <FileCode2 strokeWidth={1.75} className={iconClass} />,
        group: t('menu.files'),
      });
    }
    return entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuild only when the trigger kind changes
  }, [trigger?.kind, commands, members, agents, references, files, conversation.kind, lead, t]);

  const entries = useMemo(() => {
    if (!trigger) return [];
    const matched = filterEntries(all, trigger.query);
    return trigger.kind === 'mention'
      ? groupEntries(matched, trigger.query ? MAX_MENTIONS : FIRST_MENTIONS)
      : matched;
  }, [all, trigger]);
  const index =
    active.key === `${triggerKey}:${trigger?.query}`
      ? Math.min(active.index, entries.length - 1)
      : 0;

  const choose = (
    entry: ComposerMenuEntry | undefined,
    current: ComposerTrigger | null = trigger,
  ) => {
    if (!entry || !current) return null;
    return applyEntry(text, current, caret, entry.value);
  };

  /** Returns true when the key was handled by the menu. */
  const onKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    apply: (next: { text: string; caret: number }) => void,
  ): boolean => {
    if (!open || entries.length === 0 || event.nativeEvent.isComposing) return false;
    if (
      event.key === 'Enter' &&
      trigger?.kind === 'command' &&
      trigger.query === entries[index]?.value
    )
      return false;
    const key = `${triggerKey}:${trigger?.query}`;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive({ key, index: (index + step + entries.length) % entries.length });
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const next = choose(entries[index]);
      if (next) apply(next);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissed(triggerKey);
      return true;
    }
    return false;
  };

  return {
    open: open && entries.length > 0,
    kind: trigger?.kind,
    query: trigger?.query ?? '',
    entries,
    activeIndex: index,
    setActiveIndex: (i: number) => setActive({ key: `${triggerKey}:${trigger?.query}`, index: i }),
    choose,
    onKeyDown,
    icon: trigger?.kind === 'command' ? <Slash /> : <AtSign />,
  };
}
