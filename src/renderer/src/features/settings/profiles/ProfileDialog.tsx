import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GitProfile, GitProvider, ID, Integration, User } from '@/domain';
import { Button, Dialog, Field, Input, SegmentedControl, Select } from '@/design-system/primitives';
import { validateProfile, type GitProfileInput, type GitProfileIssue } from '@/shared/git-profiles';
import { accountOptions, gitProviders, withAccount } from '../lib/git-profile-view';
import { ProfileAccountField } from './ProfileAccountField';
import { GitProviderMark } from '@/design-system/brands';

export interface ProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The profile being edited; absent when adding (or duplicating). */
  editingId?: ID;
  /** What the form starts with. */
  initial: GitProfileInput;
  profiles: GitProfile[];
  /** Undefined while loading. */
  integrations?: Integration[];
  user?: User;
  busy: boolean;
  onSubmit: (input: GitProfileInput) => Promise<boolean>;
}

type SigningKind = GitProfileInput['signing']['kind'];
const signingKinds: SigningKind[] = ['none', 'ssh', 'gpg'];

/** Adds or edits a Git profile: name, service and account, author, signing. */
export function ProfileDialog({
  open,
  onOpenChange,
  editingId,
  initial,
  profiles,
  integrations,
  user,
  busy,
  onSubmit,
}: ProfileDialogProps) {
  const { t } = useTranslation('settings');
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState(false);
  // Start from `initial` every time the dialog opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(initial);
      setTouched(false);
    }
  }

  const others = profiles.filter((profile) => profile.id !== editingId);
  const issues = validateProfile(draft, others);
  const error = (...keys: GitProfileIssue[]) => {
    const issue = keys.find((key) => issues.includes(key));
    // A taken name shows right away; the rest wait for the first save.
    if (!issue || (!touched && issue !== 'label-taken')) return undefined;
    return t(`profiles.errors.${issue}`);
  };

  const accounts = accountOptions(integrations, draft.provider);
  const currentAccount = accounts.find((account) => account.id === draft.accountId);
  const pick = (provider: GitProvider, accountId?: ID) => {
    const list = accountOptions(integrations, provider);
    const account = accountId
      ? list.find((item) => item.id === accountId)
      : provider === draft.provider
        ? currentAccount
        : list[0];
    setDraft(withAccount(draft, provider, account, currentAccount, user));
  };
  const patch = (next: Partial<GitProfileInput>) => setDraft({ ...draft, ...next });

  const [failed, setFailed] = useState(false);
  const submit = async () => {
    if (busy) return;
    setFailed(false);
    setTouched(true);
    if (issues.length) return;
    const signing =
      draft.signing.kind === 'none'
        ? { kind: 'none' as const }
        : { kind: draft.signing.kind, key: draft.signing.key?.trim() };
    const saved = await onSubmit({
      ...draft,
      label: draft.label.trim(),
      authorName: draft.authorName.trim(),
      authorEmail: draft.authorEmail.trim(),
      signing,
    });
    if (saved) onOpenChange(false);
    else setFailed(true);
  };

  // Spelled out, not built from the kind, so a search for each key finds its use.
  const keyField =
    draft.signing.kind === 'gpg'
      ? { label: t('profiles.dialog.gpgKey'), placeholder: t('profiles.dialog.gpgPlaceholder') }
      : { label: t('profiles.dialog.sshKey'), placeholder: t('profiles.dialog.sshPlaceholder') };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title={t(editingId ? 'profiles.dialog.editTitle' : 'profiles.dialog.addTitle')}
      description={t('profiles.dialog.description')}
      closeLabel={t('common:actions.close')}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="git-profile-form"
            loading={busy}
            disabled={touched && issues.length > 0}
          >
            {t(editingId ? 'profiles.dialog.save' : 'profiles.dialog.create')}
          </Button>
        </>
      }
    >
      <form
        id="git-profile-form"
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {failed ? (
          <p role="alert" className="text-sm text-danger">
            {t('profiles.saveFailed')}
          </p>
        ) : null}
        <Field label={t('profiles.dialog.label')} error={error('label', 'label-taken')}>
          <Input
            value={draft.label}
            placeholder={t('profiles.dialog.labelPlaceholder')}
            autoComplete="off"
            onChange={(event) => patch({ label: event.target.value })}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('profiles.dialog.service')}>
            <Select<GitProvider>
              value={draft.provider}
              onValueChange={(provider) => pick(provider)}
              options={gitProviders.map((provider) => ({
                value: provider,
                label: t(`profiles.services.${provider}`),
                icon: <GitProviderMark provider={provider} size={16} />,
              }))}
            />
          </Field>
          {draft.provider === 'local' ? null : (
            <ProfileAccountField
              provider={draft.provider}
              accounts={integrations ? accounts : undefined}
              value={draft.accountId}
              onChange={(accountId) => pick(draft.provider, accountId)}
              error={error('account')}
              onNavigate={() => onOpenChange(false)}
            />
          )}
        </div>
        {draft.provider === 'local' ? (
          <p className="-mt-2 text-xs text-fg-muted">{t('profiles.dialog.localHint')}</p>
        ) : null}

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('profiles.dialog.authorName')} error={error('name')}>
            <Input
              value={draft.authorName}
              autoComplete="off"
              onChange={(event) => patch({ authorName: event.target.value })}
            />
          </Field>
          <Field label={t('profiles.dialog.authorEmail')} error={error('email')}>
            <Input
              type="email"
              className="font-mono text-xs"
              value={draft.authorEmail}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => patch({ authorEmail: event.target.value })}
            />
          </Field>
        </div>

        <div className="flex flex-col gap-1.5">
          <span id="git-profile-signing" className="text-sm font-medium text-fg-secondary">
            {t('profiles.dialog.signing')}
          </span>
          <SegmentedControl<SigningKind>
            aria-label={t('profiles.dialog.signing')}
            className="self-start"
            value={draft.signing.kind}
            onValueChange={(kind) => patch({ signing: { kind, key: draft.signing.key } })}
            options={signingKinds.map((kind) => ({
              value: kind,
              label: t(`profiles.signingKinds.${kind}`),
            }))}
          />
        </div>
        {draft.signing.kind === 'none' ? null : (
          <Field label={keyField.label} error={error('key')}>
            <Input
              className="font-mono text-xs"
              value={draft.signing.key ?? ''}
              placeholder={keyField.placeholder}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) =>
                patch({ signing: { kind: draft.signing.kind, key: event.target.value } })
              }
            />
          </Field>
        )}
      </form>
    </Dialog>
  );
}
