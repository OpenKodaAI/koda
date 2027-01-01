import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { draftOf, patchOf, type SourceLink } from './source-draft';
import { SourceFields } from './SourceFields';
import { SourceNotice } from './SourceNotice';
import type { TrackerAccount } from './use-trackers';
import { WriteBack } from './WriteBack';

export interface EditSourceDialogProps {
  link: SourceLink;
  account: TrackerAccount | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Everything a link can be told, for one team or project. */
export function EditSourceDialog({ link, account, open, onOpenChange }: EditSourceDialogProps) {
  const { t } = useTranslation('settings');
  const [before] = useState(() => draftOf(link));
  const [draft, setDraft] = useState(before);
  const save = useCommand('taskSources.update');
  const { source, accountId, scopeId, scopeName: name } = link;
  const preview = useQuery('taskSources.preview', { source, accountId, scopeId });

  const submit = async () => {
    const patch = patchOf(before, draft);
    if (Object.keys(patch).length > 0 && !(await save.run({ id: link.id, patch }))) return;
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      busy={save.state === 'pending'}
      title={t('taskSources.dialog.editTitle', { name })}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={save.state === 'pending'}
            onClick={() => void submit()}
          >
            {t('taskSources.dialog.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <SourceFields
          source={source}
          accountId={accountId}
          preview={preview.data}
          notice={
            preview.status === 'loading' ? (
              <p role="status" className="text-sm text-fg-muted">
                {t('taskSources.dialog.checking')}
              </p>
            ) : (
              <SourceNotice
                error={preview.error}
                account={link}
                text={t('taskSources.previewFailed', { name })}
                onRetry={() => void preview.refetch()}
              />
            )
          }
          draft={draft}
          onChange={setDraft}
        />
        <WriteBack
          link={link}
          account={account?.handle ?? t('taskSources.unknownAccount')}
          readOnly={preview.data ? preview.data.needs !== undefined : link.transport === 'mcp'}
        />
      </div>
    </Dialog>
  );
}
