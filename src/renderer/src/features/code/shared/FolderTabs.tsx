import { Folder, SquareTerminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Tabs } from '@/design-system/primitives';

/** The sections of a project without Git. The others have nothing to ask. */
export function FolderTabs({ repoId, terminal }: { repoId: string; terminal: boolean }) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  return (
    <Tabs
      label={t('tabs.label')}
      value={terminal ? 'terminal' : 'folder'}
      onValueChange={(next) => navigate(`/code/${repoId}${next === 'terminal' ? '/terminal' : ''}`)}
      items={[
        { value: 'folder', label: t('folder.label'), icon: <Folder strokeWidth={1.75} /> },
        {
          value: 'terminal',
          label: t('tabs.terminal'),
          icon: <SquareTerminal strokeWidth={1.75} />,
        },
      ]}
    />
  );
}
