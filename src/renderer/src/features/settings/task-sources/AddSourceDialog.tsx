import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { Button, Dialog, Field, Select, toast } from '@/design-system/primitives';
import { errorCode, useCommand, useQuery, type InputOf } from '@/services';
import { newDraft, type SourceDraft } from './source-draft';
import { KeyHint } from './KeyHint';
import { ScopeField } from './ScopeField';
import { SourceFields } from './SourceFields';
import { SourceNotice } from './SourceNotice';
import type { TrackerAccount } from './use-trackers';

type Scope = InputOf<'taskSources.preview'>;

export interface AddSourceDialogProps {
  accounts: readonly TrackerAccount[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Finds a team or project, shows how its issues land here, and links it. */
export function AddSourceDialog({ accounts, open, onOpenChange }: AddSourceDialogProps) {
  const { t } = useTranslation('settings');
  const create = useCommand('taskSources.create');
  const [picked, setPicked] = useState<string>();
  const [scopeId, setScopeId] = useState('');
  /** What was looked up last; the form follows once the tracker knows it. */
  const [asked, setAsked] = useState<Scope>();
  const [edited, setEdited] = useState<SourceDraft>();
  const account = accounts.find((item) => item.id === picked) ?? accounts[0];

  const preview = useQuery(
    'taskSources.preview',
    asked ?? { source: 'linear', accountId: 'acc_' as Scope['accountId'], scopeId: '' },
    { enabled: asked !== undefined },
  );
  const found = asked ? preview.data : undefined;
  const draft = edited ?? (found && newDraft(found));
  const looking = asked !== undefined && preview.status === 'loading';

  const look = (id: string) => {
    const typed = id.trim();
    if (!account || !typed || looking) return;
    const scope = { source: account.source, accountId: account.id, scopeId: typed };
    if (JSON.stringify(scope) === JSON.stringify(asked)) void preview.refetch();
    else setAsked(scope);
  };
  const again = () => {
    setAsked(undefined);
    setEdited(undefined);
  };
  const submit = async () => {
    if (!asked || !draft) return;
    const link = await create.run({ ...asked, ...draft });
    if (!link) return;
    toast({ tone: 'success', title: t('taskSources.toasts.added', { name: link.scopeName }) });
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size={found ? 'lg' : 'md'}
      busy={create.state === 'pending'}
      title={t('taskSources.dialog.addTitle')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common:actions.cancel')}
          </Button>
          {found ? (
            <Button
              variant="primary"
              loading={create.state === 'pending'}
              onClick={() => void submit()}
            >
              {t('taskSources.dialog.create')}
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={looking}
              disabled={!scopeId.trim()}
              onClick={() => look(scopeId)}
            >
              {t('taskSources.dialog.check')}
            </Button>
          )}
        </>
      }
    >
      {asked && found && draft ? (
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-2 text-sm text-fg">
            <BrandIcon brand={asked.source} size={16} label={null} />
            <span role="status" className="min-w-0 flex-1 truncate">
              {t('taskSources.dialog.found', { name: found.scopeName })}
            </span>
            <Button size="sm" variant="ghost" onClick={again}>
              {t('taskSources.dialog.again')}
            </Button>
          </div>
          {errorCode(create.error) === 'integrations.api_credential_required' ? (
            <KeyHint {...asked} required />
          ) : null}
          <SourceFields
            source={asked.source}
            accountId={asked.accountId}
            preview={found}
            draft={draft}
            onChange={setEdited}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label={t('taskSources.dialog.account')}>
            <Select
              value={account?.id as string}
              onValueChange={(id) => {
                setPicked(id);
                setScopeId('');
                setAsked(undefined);
              }}
              options={accounts.map((item) => ({
                value: item.id as string,
                label: `${item.service} · ${item.name}`,
                icon: <BrandIcon brand={item.source} size={14} label={null} />,
              }))}
            />
          </Field>
          {account ? (
            <ScopeField
              key={account.id}
              account={account}
              value={scopeId}
              onChange={setScopeId}
              onLook={look}
            />
          ) : null}
          {asked && preview.status === 'error' ? (
            <SourceNotice error={preview.error} account={asked} />
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
