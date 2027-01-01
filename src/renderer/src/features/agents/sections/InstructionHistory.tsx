import { useState } from 'react';
import { History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Menu, MenuItem, MenuLabel, Skeleton, Timestamp } from '@/design-system/primitives';
import { useQuery, type AgentView } from '@/services';
import { Retry } from '../common/Retry';
import { useDraft } from '../store/draft-context';

type Draft = { text: string; set: (text: string) => void };

/** Asked for when the menu opens: fifty versions can be long. */
function Versions({ id, text, set, kept }: Draft & { id: AgentView['coreId']; kept?: string }) {
  const { t } = useTranslation('agents');
  const { data, status, refetch } = useQuery('agents.instructionVersions', { id });
  if (!data) return status === 'error' ? <Retry retry={refetch} /> : <Skeleton lines={3} />;
  const tokens = (value: string) =>
    t('instructions.tokensShort', { count: Math.round(value.length / 4) });
  return (
    <>
      {kept !== undefined && kept !== text ? (
        <MenuItem onSelect={() => set(kept)}>
          <span className="flex min-w-56 flex-col">
            <span>{t('instructions.unsaved')}</span>
            <span className="text-xs text-fg-muted">{tokens(kept)}</span>
          </span>
        </MenuItem>
      ) : null}
      {data.map((row, index) => (
        <MenuItem key={row.version} onSelect={() => set(row.text)}>
          <span className="flex min-w-56 items-center gap-3">
            <span className="flex flex-1 flex-col">
              <span>
                {index === 0
                  ? t('instructions.current', { version: row.version })
                  : t('instructions.version', { version: row.version })}
              </span>
              <span className="text-xs text-fg-muted">
                {t(`instructions.author.${row.author}`)} · {tokens(row.text)}
              </span>
            </span>
            <Timestamp date={row.createdAt} className="text-xs" />
          </span>
        </MenuItem>
      ))}
    </>
  );
}

/**
 * The versions the Core kept (L10 §2, newest first). A choice only fills the editor, so nothing
 * changes until the person saves, and what they were writing stays in the list (R5596).
 */
export function InstructionHistory() {
  const { t } = useTranslation('agents');
  const id = useDraft((state) => state.original.coreId);
  const saved = useDraft((state) => state.original.instructions);
  const text = useDraft((state) => state.draft.instructions);
  const set = useDraft((state) => state.set);
  const [chosen, choose] = useState<string>();
  const [kept, keep] = useState<string>();
  return (
    <Menu
      align="end"
      trigger={
        <Button size="sm" variant="ghost" icon={<History strokeWidth={1.75} />}>
          {t('instructions.history')}
        </Button>
      }
    >
      <MenuLabel>{t('instructions.versions')}</MenuLabel>
      <Versions
        id={id}
        text={text}
        {...(kept === undefined ? {} : { kept })}
        set={(next) => {
          if (text !== saved && text !== chosen) keep(text);
          choose(next);
          set('instructions', next);
        }}
      />
    </Menu>
  );
}
