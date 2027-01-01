import { Archive } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Menu, MenuItem, MenuLabel } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { treeInput } from '@/services/code';
import { CommandError } from '../shared/CommandError';
import { CodeQueryState } from '../shared/CodeQueryState';

export function StashMenu({
  id,
  disabled,
  canStash,
  onStash,
}: {
  id: string;
  disabled: boolean;
  canStash: boolean;
  onStash: () => void;
}) {
  const { t } = useTranslation('code');
  const input = treeInput(id);
  const stashes = useQuery('code.stashList', input);
  const pop = useCommand('code.stashPop');
  return (
    <>
      <Menu
        align="start"
        contentClassName="w-72"
        trigger={
          <Button
            variant="ghost"
            size="sm"
            icon={<Archive strokeWidth={1.75} />}
            disabled={disabled || pop.state === 'pending'}
          >
            {t('commit.stashes')}
          </Button>
        }
      >
        <MenuItem disabled={!canStash} onSelect={onStash}>
          {t('commit.stash')}
        </MenuItem>
        <MenuLabel>{t('commit.pop')}</MenuLabel>
        <CodeQueryState query={stashes} />
        {stashes.status === 'ready' && stashes.data?.length === 0 && (
          <MenuLabel>{t('commit.noStashes')}</MenuLabel>
        )}
        {stashes.data?.map((stash) => (
          <MenuItem
            key={stash.index}
            disabled={stashes.refetching || !!stashes.error}
            onSelect={() => void pop.run({ ...input, index: stash.index })}
          >
            <span className="truncate" title={stash.message}>
              #{stash.index} · {stash.message}
            </span>
          </MenuItem>
        ))}
      </Menu>
      <CommandError error={pop.error} />
    </>
  );
}
