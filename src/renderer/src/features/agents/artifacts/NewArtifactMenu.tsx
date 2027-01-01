import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ArtifactType } from '@/domain';
import { Button, Menu, MenuItem, MenuLabel } from '@/design-system/primitives';
import { artifactTypeIcons } from './ArtifactTypeIcon';
import { artifactInk, artifactTint } from './thumbnail';

/** What an agent can be asked to start from the artifacts toolbar. */
export const creatableTypes = ['document', 'slides', 'sheet', 'chart', 'image'] as const;
export type CreatableType = (typeof creatableTypes)[number];

export interface NewArtifactMenuProps {
  agentName: string;
  onCreate: (type: CreatableType) => void;
}

function TypeTile({ type }: { type: ArtifactType }) {
  const Icon = artifactTypeIcons[type];
  return (
    <span
      className="-mx-0.5 flex size-5 shrink-0 items-center justify-center rounded-[5px]"
      style={{ background: artifactTint(type), color: artifactInk(type) }}
    >
      <Icon strokeWidth={1.75} className="size-3" aria-hidden />
    </span>
  );
}

/** "New": a short menu of file types, each a tinted tile, that asks the agent to start one. */
export function NewArtifactMenu({ agentName, onCreate }: NewArtifactMenuProps) {
  const { t } = useTranslation('agents');
  return (
    <Menu
      align="end"
      trigger={
        <Button size="sm" variant="secondary" icon={<Plus strokeWidth={1.75} />}>
          {t('artifacts.create.button')}
        </Button>
      }
    >
      <MenuLabel>{t('artifacts.create.label', { name: agentName })}</MenuLabel>
      {creatableTypes.map((type) => (
        <MenuItem key={type} icon={<TypeTile type={type} />} onSelect={() => onCreate(type)}>
          {t(`artifacts.create.kinds.${type}`)}
        </MenuItem>
      ))}
    </Menu>
  );
}
