import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, Skeleton, toast } from '@/design-system/primitives';
import { useCommand, useQuery, type BrowserProfile, type ComputerSession } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { isRowVisible, useSettingsSearch } from '../lib/search-context';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { BrowserProfileRow, useProfileName } from './BrowserProfileRow';
import { ProfileNameDialog } from './ProfileNameDialog';

const ADD_ID = 'browser-profiles-add';
type Ask = { what: 'clear' | 'delete'; profile: BrowserProfile };

/** The folders with the sign-ins of the browsers (L23 §5.2): add, rename, clear and delete. */
export function BrowserProfilesGroup({ live }: { live: ComputerSession[] }) {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const profiles = useQuery('browser.profiles.list', {});
  const create = useCommand('browser.profiles.create');
  const rename = useCommand('browser.profiles.rename');
  const [naming, setNaming] = useState<{ profile?: BrowserProfile }>();
  const [ask, setAsk] = useState<Ask>();
  const [asking, setAsking] = useState(false);
  useDialogTrigger(naming !== undefined, ADD_ID);
  useDialogTrigger(asking, ADD_ID);
  if (!isRowVisible(search, 'browserProfiles')) return null;

  const save = async (name: string) => {
    const id = naming?.profile?.id;
    const saved = id ? await rename.run({ id, name }) : await create.run({ name });
    if (saved) setNaming(undefined);
  };

  return (
    <SettingGroup
      id="browserProfiles"
      description={t('rows.browserProfiles.description')}
      action={
        <Button
          id={ADD_ID}
          size="sm"
          variant="secondary"
          icon={<Plus strokeWidth={1.75} />}
          onClick={() => setNaming({})}
        >
          {t('computer.profile.add')}
        </Button>
      }
    >
      {profiles.data ? (
        <ul className="flex flex-col divide-y divide-line">
          {profiles.data.map((profile) => (
            <BrowserProfileRow
              key={profile.id}
              profile={profile}
              usedBy={live.filter((session) => session.profileId === profile.id)}
              onRename={() => setNaming({ profile })}
              onClear={() => {
                setAsk({ what: 'clear', profile });
                setAsking(true);
              }}
              onDelete={() => {
                setAsk({ what: 'delete', profile });
                setAsking(true);
              }}
            />
          ))}
        </ul>
      ) : profiles.status === 'loading' ? (
        <Skeleton lines={3} className="py-3" />
      ) : (
        <div className="py-3">
          <QueryNotice query={profiles} />
        </div>
      )}
      {naming ? (
        <ProfileNameDialog
          initial={naming.profile?.name ?? ''}
          renaming={naming.profile !== undefined}
          busy={create.state === 'pending' || rename.state === 'pending'}
          onClose={() => setNaming(undefined)}
          onSave={(name) => void save(name)}
        />
      ) : null}
      {ask ? <AskDialog ask={ask} open={asking} onOpenChange={setAsking} /> : null}
    </SettingGroup>
  );
}

/** Both take sign-ins away for good, so both ask. */
function AskDialog({
  ask: { what, profile },
  open,
  onOpenChange,
}: {
  ask: Ask;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation('settings');
  const name = useProfileName(profile);
  const clear = useCommand('browser.profiles.clearData');
  const remove = useCommand('browser.profiles.delete');
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(`computer.profile.${what}Title`, { name })}
      description={t(`computer.profile.${what}Text`)}
      confirmLabel={t(`computer.profile.${what}`)}
      cancelLabel={t('common:actions.cancel')}
      closeLabel={t('common:actions.close')}
      onConfirm={async () => {
        const { id } = profile;
        const done = what === 'clear' ? await clear.run({ id }) : await remove.run({ id });
        if (done) toast({ tone: 'success', title: t(`computer.profile.${what}Done`, { name }) });
      }}
    />
  );
}
