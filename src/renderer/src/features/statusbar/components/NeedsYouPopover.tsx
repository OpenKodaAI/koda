import { ArrowUpRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, PopoverClose, StatusGlyph } from '@/design-system/primitives';
import { legacyEntityId, legacyRoute, useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { ListState } from './ListState';
import { PopoverSection } from './PopoverSection';

export interface NeedsYouPopoverProps {
  /** The count of the snapshot: the list is only its first rows. */
  count: number;
  agents: Agent[];
}

/** What waits on the person (`needsYou.list`, L25), each with a link to where it is answered. */
export function NeedsYouPopover({ count, agents }: NeedsYouPopoverProps) {
  const { t } = useTranslation('statusbar');
  const navigate = useNavigate();
  const query = useQuery('needsYou.list', {});
  const pending = (query.data?.items ?? []).map((row) => ({
    id: row.key,
    title: 'raw' in row.title ? row.title.raw : translateMessage(row.title),
    href: legacyRoute(row.href),
    agent: agents.find((agent) => agent.id === legacyEntityId(row.agentId ?? '')),
  }));
  const more = query.data ? count - pending.length : 0;

  return (
    <PopoverSection
      title={t('needsYou.title')}
      className="flex flex-col gap-0.5 px-1.5 pb-1.5"
      footer={
        <PopoverClose asChild>
          <Button size="sm" variant="ghost" onClick={() => navigate('/inbox')}>
            {t('needsYou.inbox')}
          </Button>
        </PopoverClose>
      }
    >
      <ListState query={query} empty={undefined} />
      {pending.map((item) => (
        <PopoverClose asChild key={item.id}>
          <button
            type="button"
            onClick={() => navigate(item.href)}
            className="group flex items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover"
          >
            {item.agent ? (
              <AgentAvatar agent={item.agent} size="sm" ringClassName="ring-overlay" />
            ) : (
              <StatusGlyph status="needs-you" size={16} />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm text-fg">{item.title}</span>
            </span>
            <ArrowUpRight
              strokeWidth={1.75}
              aria-label={t('needsYou.open')}
              className="size-3.5 shrink-0 text-fg-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            />
          </button>
        </PopoverClose>
      ))}
      {more > 0 ? (
        <p className="px-1.5 pt-1 text-xs text-fg-muted tabular">
          {t('needsYou.more', { count: more })}
        </p>
      ) : null}
    </PopoverSection>
  );
}
