import { BookOpen, Blocks, FileUp, ImagePlus, Link2, Plus } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, Menu, MenuItem, MenuSub } from '@/design-system/primitives';
import { coreEntityId, isId, KODA_TARGET, useQuery } from '@/services';
import { useChat } from '../chat-context';

export interface AddMenuProps {
  disabled: boolean;
  onAttach: (files: readonly File[]) => void;
  onAddLink: () => void;
  onMcp?: () => void;
  onPick: () => void;
  onReference: (item: string) => void;
}

export function AddMenu({
  disabled,
  onAttach,
  onAddLink,
  onMcp,
  onPick,
  onReference,
}: AddMenuProps) {
  const { t } = useTranslation('chat');
  const { lead } = useChat();
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const agentId = lead && coreEntityId('agt', lead.id);
  const { data, status, refetch } = useQuery(
    'knowledge.list',
    { agentId: agentId as `agt_${string}` },
    { enabled: !!agentId },
  );
  const knowledge =
    data?.filter(
      (item) => item.status === 'indexed' && item.agentId === agentId && isId('kno', item.id),
    ) ?? [];
  const onFiles = (files: FileList | null) => {
    if (files?.length) onAttach(Array.from(files));
  };
  const native = KODA_TARGET === 'desktop';
  return (
    <>
      {native ? null : (
        <>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              onFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <input
            ref={imageInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              onFiles(event.target.files);
              event.target.value = '';
            }}
          />
        </>
      )}
      <Menu
        side="top"
        trigger={
          <IconButton disabled={disabled} label={t('composer.add')} size="md">
            <Plus strokeWidth={1.75} />
          </IconButton>
        }
      >
        <MenuItem
          icon={<FileUp strokeWidth={1.75} />}
          onSelect={native ? onPick : () => fileInput.current?.click()}
        >
          {t('composer.uploadFile')}
        </MenuItem>
        <MenuItem
          icon={<ImagePlus strokeWidth={1.75} />}
          onSelect={native ? onPick : () => imageInput.current?.click()}
        >
          {t('composer.addImage')}
        </MenuItem>
        <MenuItem icon={<Link2 strokeWidth={1.75} />} onSelect={onAddLink}>
          {t('composer.addLink')}
        </MenuItem>
        {onMcp && (
          <MenuItem icon={<Blocks strokeWidth={1.75} />} onSelect={onMcp}>
            {t('mcpDraft.title')}
          </MenuItem>
        )}
        <MenuSub label={t('composer.fromKnowledge')} icon={<BookOpen strokeWidth={1.75} />}>
          {status === 'loading' ? (
            <MenuItem disabled>{t('common:loading')}</MenuItem>
          ) : status === 'error' ? (
            <MenuItem onSelect={() => void refetch()}>{t('common:actions.retry')}</MenuItem>
          ) : knowledge.length ? (
            knowledge.map((item) => (
              <MenuItem key={item.id} onSelect={() => onReference(item.id)}>
                <span className="max-w-64 truncate">{item.name}</span>
              </MenuItem>
            ))
          ) : (
            <MenuItem disabled>{t('composer.noKnowledge')}</MenuItem>
          )}
        </MenuSub>
      </Menu>
    </>
  );
}
