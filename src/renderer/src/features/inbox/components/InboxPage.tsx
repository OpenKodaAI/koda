import { CheckCheck, Inbox } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useScreenControl } from '@/features/computer';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import {
  Button,
  ComingSoon,
  EmptyState,
  Page,
  PageHeader,
  Tabs,
  toast,
} from '@/design-system/primitives';
import { useAgentViews, useLeadAgent } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { RightPanelContent, useLayout, usePageTab } from '@/shared/layout';
import { useElementWidth } from '../hooks/use-element-width';
import { useInbox } from '../hooks/use-inbox';
import { useInboxKeys } from '../hooks/use-inbox-keys';
import { answer, markAllRead, setRead, snooze, unsnooze } from '../lib/commands';
import { FILTERS, canMarkAllRead, stepSelection, type InboxEntry } from '../lib/inbox-view';
import { useInboxStore } from '../store';
import { CaughtUp } from './CaughtUp';
import { InboxList } from './InboxList';
import { InboxPreview } from './InboxPreview';
import { InboxSkeleton } from './InboxSkeleton';

const WIDE = 820;

/** /inbox — everything that happened while you were away, most urgent first. */
export function InboxPage() {
  const { t } = useTranslation('inbox');
  const dates = useDates();
  const navigate = useNavigate();
  const agentList = useAgentViews();
  const lead = useLeadAgent();
  const { list, rows, counts } = useInbox();
  const store = useInboxStore();
  const { filter, showRead } = store;
  const bodyRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(bodyRef);
  // Wide: list + preview side by side. Narrow: the preview moves to the right panel (if open).
  // Mounting panel content only narrows the page further, so this never oscillates.
  const wide = width === 0 || width >= WIDE;
  const panelOpen = useLayout((state) => state.rightPanelOpen);
  const previewInPanel = !wide && panelOpen;

  const agents = useMemo(
    () => new Map((agentList.data ?? []).map((agent) => [agent.id, agent])),
    [agentList.data],
  );
  usePageTab({
    title: t('title'),
    icon: <Inbox strokeWidth={1.75} />,
  });

  const loaded = list.status === 'ready' || rows.length > 0;
  const caughtUp = loaded && rows.length === 0 && !list.hasMore;
  const selected =
    rows.find((item) => item.id === store.selectedId) ?? (wide ? rows[0] : undefined);

  const open = (item: InboxEntry) => {
    if (!item.read && !item.waiting) void setRead(item.id, true);
    void navigate(item.href);
  };
  const toggleRead = (item: InboxEntry) => {
    if (!item.waiting) void setRead(item.id, !item.read);
  };
  const snoozeItem = async (item: InboxEntry) => {
    const until = await snooze(item.id);
    if (!until) return;
    const time = `${dates.words(until, { weekday: 'long' })}, ${dates.time(until)}`;
    toast({
      title: t('snoozed.title', { time }),
      description: item.title,
      action: { label: t('common:actions.undo'), onClick: () => void unsnooze(item.id) },
    });
  };
  const select = (item: InboxEntry) =>
    wide || previewInPanel ? store.select(item.id) : open(item);

  const screen = useScreenControl();
  useInboxKeys({
    onMove: (step) => {
      const next = stepSelection(
        rows.map((item) => item.id),
        selected?.id,
        step,
      );
      if (!next) return;
      store.select(next);
      document.querySelector(`[data-inbox-id="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    onToggleRead: () => selected && toggleRead(selected),
    onOpen: () => selected && open(selected),
    onChoose: (index) => {
      // The decision says that only the pointer answers while an agent has the screen.
      if (screen) return;
      const option = selected?.decision?.options[index];
      if (selected && option) answer(selected, option);
    },
  });

  return (
    <Page>
      <PageHeader
        title={t('title')}
        icon={<Inbox strokeWidth={1.75} />}
        count={counts?.all}
        actions={
          <Button
            variant="ghost"
            size="sm"
            icon={<CheckCheck strokeWidth={1.75} />}
            disabled={!canMarkAllRead(rows, list.hasMore)}
            onClick={() => void markAllRead()}
          >
            <span className="max-sm:sr-only">{t('markAllRead')}</span>
          </Button>
        }
        tabs={
          <Tabs
            label={t('filtersLabel')}
            value={filter}
            onValueChange={(value) => store.setFilter(value as typeof filter)}
            items={FILTERS.map((value) => ({
              value,
              label: t(`filters.${value}`),
              count: counts?.[value] || undefined,
            }))}
          />
        }
      />
      <div ref={bodyRef} className="flex min-h-0 flex-1">
        {list.status === 'unavailable' ? (
          <ComingSoon fill />
        ) : list.status === 'error' && !loaded ? (
          <EmptyState
            className="flex-1"
            icon={<Inbox strokeWidth={1.75} />}
            title={list.error ? translateMessage(list.error.messageRef) : t('loadFailed')}
            action={
              <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
                {t('common:actions.retry')}
              </Button>
            }
          />
        ) : !loaded ? (
          <InboxSkeleton />
        ) : caughtUp ? (
          <CaughtUp
            spec={lead?.mascot}
            readHidden={!showRead}
            onShowRead={() => store.setShowRead(true)}
          />
        ) : (
          <>
            <div
              className={
                wide
                  ? 'flex w-[420px] shrink-0 flex-col border-r border-line'
                  : 'flex min-w-0 flex-1 flex-col'
              }
            >
              <InboxList
                items={rows}
                list={list}
                agents={agents}
                selectedId={selected?.id}
                onSelect={select}
                onToggleRead={toggleRead}
                onSnooze={(item) => void snoozeItem(item)}
                onOpen={open}
              />
            </div>
            {wide && selected ? (
              <InboxPreview
                key={selected.id}
                item={selected}
                agent={selected.agentId ? agents.get(selected.agentId) : undefined}
                onToggleRead={() => toggleRead(selected)}
                onSnooze={() => void snoozeItem(selected)}
                onOpen={() => open(selected)}
              />
            ) : null}
          </>
        )}
      </div>
      {!caughtUp && previewInPanel && selected ? (
        <RightPanelContent>
          <InboxPreview
            compact
            item={selected}
            agent={selected.agentId ? agents.get(selected.agentId) : undefined}
            onToggleRead={() => toggleRead(selected)}
            onSnooze={() => void snoozeItem(selected)}
            onOpen={() => open(selected)}
          />
        </RightPanelContent>
      ) : null}
    </Page>
  );
}
