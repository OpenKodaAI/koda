import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { GitProfile, ID } from '@/domain';
import { Button, Dialog, Field, Select } from '@/design-system/primitives';
import { removalPlan } from '../lib/git-profile-view';
import { GitProviderMark } from '@/design-system/brands';

export interface RemoveProfileDialogProps {
  open: boolean;
  /** The profile to remove; kept after closing so the exit animation keeps its text. */
  profile?: GitProfile;
  profiles: GitProfile[];
  /** Projects that work under it. */
  projects: number;
  onOpenChange: (open: boolean) => void;
  /** `choice` is the picked profile: where its projects go, or the new default. */
  busy: boolean;
  onConfirm: (choice: ID | undefined) => void;
}

/**
 * Confirms removing a profile. When projects use it, asks where they move; when it is the
 * default, asks which profile takes over.
 */
export function RemoveProfileDialog({
  open,
  profile,
  profiles,
  projects,
  onOpenChange,
  busy,
  onConfirm,
}: RemoveProfileDialogProps) {
  const { t } = useTranslation('settings');
  const plan = profile ? removalPlan(profile, profiles, projects) : undefined;
  const [choice, setChoice] = useState<ID | undefined>(plan?.preselected);
  // Preselect again each time the dialog opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setChoice(plan?.preselected);
  }

  const label = profile?.label ?? '';
  let body: ReactNode = null;
  if (plan && plan.targets.length === 0) {
    body = <p className="text-sm text-fg-muted">{t('profiles.removeDialog.last')}</p>;
  } else if (plan && plan.asks !== 'none') {
    body = (
      <Field
        label={
          plan.asks === 'default'
            ? t('profiles.removeDialog.newDefault')
            : t('profiles.removeDialog.move', { count: projects })
        }
        hint={
          plan.asks === 'default' && projects > 0
            ? t('profiles.removeDialog.newDefaultHint', { label })
            : undefined
        }
      >
        <Select
          value={choice}
          onValueChange={setChoice}
          options={plan.targets.map((item) => ({
            value: item.id,
            label: item.isDefault ? `${item.label} · ${t('profiles.default')}` : item.label,
            icon: <GitProviderMark provider={item.provider} size={16} />,
          }))}
        />
      </Field>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      size="sm"
      title={t('profiles.removeDialog.title', { label })}
      description={t('profiles.removeDialog.description')}
      closeLabel={t('common:actions.close')}
      hideClose
      initialFocus="first"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            loading={busy}
            variant="danger"
            onClick={() => {
              onConfirm(choice);
            }}
          >
            {t('profiles.removeDialog.confirm')}
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
