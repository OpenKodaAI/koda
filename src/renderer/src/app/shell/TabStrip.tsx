import { Plus } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { IconButton, Tooltip } from '@/design-system/primitives';
import { openQuickSearch } from '@/features/search';
import { useTabs } from '@/shared/layout';
import { TabItem } from './TabItem';

const FADE = 24;

/**
 * The open pages as tabs: click to switch, drag to reorder, scrolls with fading edges. One page
 * needs no tab: its header already says where you are.
 */
export function TabStrip() {
  const { t } = useTranslation('sidebar');
  const navigate = useNavigate();
  const tabs = useTabs((state) => state.tabs);
  const activeId = useTabs((state) => state.activeId);
  const { activate, close, move } = useTabs.getState();
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [dragId, setDragId] = useState<string | null>(null);

  const updateEdges = () => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  };

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => updateEdges());
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabs.length]);

  // Keep the active tab in view.
  useEffect(() => {
    scroller.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  const select = (id: string, path: string) => {
    activate(id);
    navigate(path);
  };

  const closeTab = (id: string) => {
    const wasActive = id === useTabs.getState().activeId;
    const path = close(id);
    if (wasActive && path) navigate(path);
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>, index: number) => {
    if (!dragId) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const from = tabs.findIndex((tab) => tab.id === dragId);
    const after = event.clientX > rect.left + rect.width / 2;
    if ((from < index && after) || (from > index && !after)) move(dragId, index);
  };

  const mask = `linear-gradient(to right, ${edges.left ? 'transparent' : 'black'}, black ${FADE}px, black calc(100% - ${FADE}px), ${edges.right ? 'transparent' : 'black'})`;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div
        ref={scroller}
        {...(tabs.length > 1 ? { role: 'tablist', 'aria-label': t('shell.tabs') } : {})}
        onScroll={updateEdges}
        className="flex min-w-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto [&::-webkit-scrollbar]:hidden"
        style={{ maskImage: mask, WebkitMaskImage: mask }}
      >
        <AnimatePresence initial={false}>
          {(tabs.length > 1 ? tabs : []).map((tab, index) => (
            <TabItem
              key={tab.id}
              tab={tab}
              active={tab.id === activeId}
              closable={tabs.length > 1}
              dragging={dragId === tab.id}
              onSelect={() => select(tab.id, tab.path)}
              onClose={() => closeTab(tab.id)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', tab.id);
                setDragId(tab.id);
              }}
              onDragOver={(event) => onDragOver(event, index)}
              onDragEnd={() => setDragId(null)}
            />
          ))}
        </AnimatePresence>
      </div>
      <Tooltip content={t('shell.newTab')} kbd={['mod', 'T']} side="bottom">
        <IconButton
          label={t('shell.newTab')}
          className="no-drag"
          onClick={() => openQuickSearch('new-tab')}
        >
          <Plus strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
