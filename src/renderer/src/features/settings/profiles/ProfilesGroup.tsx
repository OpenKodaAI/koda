import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GitProfile, ID } from '@/domain';
import { MascotLoader } from '@/design-system/mascots';
import { Button, ComingSoon, toast } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { useGitProfiles } from '@/services/code';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useGitIntegrations } from '@/services/integrations';
import { changedFields } from '@/shared/lib/edits';
import { profileFields, type GitProfileInput } from '@/shared/git-profiles';
import { SettingGroup } from '../components/SettingGroup';
import { isRowVisible, useSettingsSearch } from '../lib/search-context';
import {
  copyLabel,
  newProfileDraft,
  profileRows,
  removalPlan,
  removeTarget,
  toInput,
} from '../lib/git-profile-view';
import { ProfileDialog } from './ProfileDialog';
import { ProfileRow } from './ProfileRow';
import { RemoveProfileDialog } from './RemoveProfileDialog';

interface Editing {
  id?: ID;
  input: GitProfileInput;
  /** The row the dialog was opened from, for focus to go back to. */
  from?: ID;
}

const ADD_BUTTON_ID = 'git-profiles-add';

/**
 * Puts focus back on a profile's row (or "Add profile" when the row is gone) once a dialog
 * closes. The dialogs open from rows and menus rather than from a trigger they own.
 */
function focusRow(id: ID | undefined) {
  requestAnimationFrame(() => {
    const row = id
      ? document.querySelector<HTMLElement>(`[data-profile="${CSS.escape(id)}"] button`)
      : null;
    (row ?? document.getElementById(ADD_BUTTON_ID))?.focus();
  });
}

/** Settings → Git → Profiles: the identities agents work as, one picked per project. */
export function ProfilesGroup() {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const { profiles, usage, status, error, refetch } = useGitProfiles();
  const create = useCommand('code.createGitProfile');
  const edit = useCommand('code.updateGitProfile');
  const setDefault = useCommand('code.setDefaultGitProfile');
  const drop = useCommand('code.removeGitProfile');
  const restore = useCommand('code.restoreGitProfiles');
  const integrations = useGitIntegrations();
  const user = useQuery('profile.get', {});

  const [editing, setEditing] = useState<Editing>();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [removing, setRemoving] = useState<GitProfile>();
  const [removeOpen, setRemoveOpen] = useState(false);
  /** Where focus goes when the profile dialog closes; a new profile's row after adding it. */
  const focusAfter = useRef<ID | undefined>(undefined);

  if (!isRowVisible(search, 'gitProfiles')) return null;

  const rows = profileRows(profiles, integrations.data, usage);
  const ready = status === 'ready';

  const openDialog = (next: Editing) => {
    focusAfter.current = next.from;
    setEditing(next);
    setDialogOpen(true);
  };
  const closeDialog = (open: boolean) => {
    setDialogOpen(open);
    if (!open) focusRow(focusAfter.current);
  };
  const add = () => openDialog({ input: newProfileDraft(integrations.data, user.data) });
  const duplicate = (profile: GitProfile) =>
    openDialog({
      from: profile.id,
      input: {
        ...toInput(profile),
        label: copyLabel(
          profile.label,
          profiles.map((item) => item.label),
          t('profiles.copy'),
        ),
      },
    });

  const submit = async (input: GitProfileInput) => {
    const fields = profileFields(input);
    const patch = editing?.id ? changedFields(profileFields(editing.input), fields) : fields;
    // The editor closes the same way when there is nothing to send (R5448).
    if (editing?.id && Object.keys(patch).length === 0) return true;
    const saved = editing?.id
      ? await edit.run({ id: editing.id, patch })
      : await create.run(fields);
    if (!saved) return false;
    focusAfter.current = saved.id;
    return true;
  };

  const makeDefault = async (profile: GitProfile) => {
    const previous = profiles.find((p) => p.isDefault);
    if (!(await setDefault.run({ id: profile.id }))) return;
    toast({
      tone: 'success',
      title: t('profiles.toasts.defaultChanged', { label: profile.label }),
      action: previous
        ? {
            label: t('common:actions.undo'),
            onClick: () => {
              void setDefault.run({ id: previous.id });
            },
          }
        : undefined,
    });
  };

  const remove = async (choice: ID | undefined) => {
    if (!removing || drop.state === 'pending') return;
    const plan = removalPlan(removing, profiles, usage[removing.id] ?? 0);
    const result = await drop.run({ id: removing.id, moveTo: removeTarget(plan, choice) });
    if (!result) return;
    setRemoveOpen(false);
    focusRow(undefined);
    toast({
      tone: 'success',
      title: t('profiles.toasts.removed', { label: removing.label }),
      action: {
        label: t('common:actions.undo'),
        onClick: () => {
          void restore.run({ snapshotToken: result.snapshotToken });
        },
      },
    });
  };

  const addButton = (
    <Button
      id={ADD_BUTTON_ID}
      size="sm"
      variant="secondary"
      icon={<Plus strokeWidth={1.75} />}
      onClick={add}
    >
      {t('profiles.add')}
    </Button>
  );

  let content;
  if (status === 'unavailable') {
    content = <ComingSoon />;
  } else if (status === 'error') {
    content = (
      <div role="alert">
        {error && translateMessage(error.messageRef)}{' '}
        <Button onClick={() => void refetch()}>{t('common:actions.retry')}</Button>
      </div>
    );
  } else if (!ready) {
    content = <MascotLoader variant="inline" className="py-3" />;
  } else if (rows.length === 0) {
    content = (
      <div className="flex flex-col items-start gap-3 py-4">
        <p className="text-sm text-fg-muted">{t('profiles.empty')}</p>
        {addButton}
      </div>
    );
  } else {
    content = rows.map((row) => (
      <ProfileRow
        key={row.profile.id}
        row={row}
        onEdit={() =>
          openDialog({ id: row.profile.id, from: row.profile.id, input: toInput(row.profile) })
        }
        onMakeDefault={() => makeDefault(row.profile)}
        onDuplicate={() => duplicate(row.profile)}
        onRemove={() => {
          setRemoving(row.profile);
          setRemoveOpen(true);
        }}
      />
    ));
  }

  return (
    <>
      <SettingGroup
        id="profiles"
        description={t('profiles.intro')}
        action={ready && rows.length > 0 ? addButton : undefined}
      >
        {content}
      </SettingGroup>
      {editing ? (
        <ProfileDialog
          open={dialogOpen}
          onOpenChange={closeDialog}
          editingId={editing.id}
          initial={editing.input}
          profiles={profiles}
          integrations={
            integrations.data ??
            (integrations.status === 'unavailable' || integrations.status === 'error'
              ? []
              : undefined)
          }
          user={user.data}
          busy={create.state === 'pending' || edit.state === 'pending'}
          onSubmit={submit}
        />
      ) : null}
      <RemoveProfileDialog
        open={removeOpen}
        profile={removing}
        profiles={profiles}
        projects={removing ? (usage[removing.id] ?? 0) : 0}
        onOpenChange={(open) => {
          setRemoveOpen(open);
          if (!open) focusRow(removing?.id);
        }}
        busy={drop.state === 'pending'}
        onConfirm={remove}
      />
    </>
  );
}
