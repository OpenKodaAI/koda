import { useTranslation } from 'react-i18next';
import { Collapse } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import { useRowDrop } from '../hooks/use-drop';
import { useSectionName } from '../hooks/use-section-name';
import { useSectionRows, type SectionRow } from '../hooks/use-section-rows';
import type { SidebarSectionState } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import { AgentRow } from './AgentRow';
import { ConversationRow } from './ConversationRow';
import { ProjectRow } from './ProjectRow';
import { SectionTitle } from './SectionTitle';

export interface SectionViewProps {
  section: SidebarSectionState;
  position: number;
  onAdd: (section: SidebarSectionState) => void;
}

/** One named section: header plus its animated, drag-sortable rows. */
export function SectionView({ section, position, onAdd }: SectionViewProps) {
  const { rows, unread } = useSectionRows(section);
  const name = useSectionName(section);

  return (
    // A group, not a region: section names ("Projects", "Agents") repeat as page landmarks.
    <div role="group" aria-label={name}>
      <SectionTitle
        section={section}
        position={position}
        hasUnread={unread > 0}
        onAdd={() => onAdd(section)}
      />
      <Collapse open={!section.collapsed} className="flex flex-col gap-px pb-0.5">
        {rows.length ? (
          rows.map((row, i) => (
            <Row key={row.key} row={row} section={section} isLast={i === rows.length - 1} />
          ))
        ) : (
          <EmptyDrop section={section} />
        )}
      </Collapse>
    </div>
  );
}

function Row({
  row,
  section,
  isLast,
}: {
  row: SectionRow;
  section: SidebarSectionState;
  isLast: boolean;
}) {
  const common = { section, index: row.index, isLast };
  switch (row.kind) {
    case 'conversation':
      return (
        <ConversationRow
          {...common}
          conversation={row.conversation}
          unread={row.unread}
          pinned={row.pinned}
          muted={row.muted}
        />
      );
    case 'agent':
      return <AgentRow {...common} agent={row.agent} />;
    case 'repo':
      return <ProjectRow {...common} repo={row.repo} />;
  }
}

/** Drop zone shown in a section with no visible rows. */
function EmptyDrop({ section }: { section: SidebarSectionState }) {
  const { t } = useTranslation('sidebar');
  const unreadOnly = useSidebarStore((state) => state.unreadOnly);
  const drop = useRowDrop(section, section.items.length);
  const active = drop.lineBefore;

  return (
    <div
      onDragOver={drop.onDragOver}
      onDrop={drop.onDrop}
      className={cn(
        'relative mx-1 flex h-9 items-center justify-center rounded-md border border-dashed text-xs text-fg-muted transition-colors duration-(--duration-fast)',
        active ? 'border-info-line bg-info-soft text-info' : 'border-line',
      )}
    >
      {unreadOnly && section.items.length ? t('section.emptyFiltered') : t('section.empty')}
    </div>
  );
}
