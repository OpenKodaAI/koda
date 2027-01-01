import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useSettingsStore } from '../lib/settings-store';
import { ProfilePhoto } from './ProfilePhoto';

interface ProfileFieldProps {
  /** Row id from the settings index. */
  id: 'displayName' | 'localEmail';
  kind: 'name' | 'email';
  stored: string;
}

/** Saves when it is left or on Enter; Escape puts back what is stored. A name cannot be empty. */
function ProfileField({ id, kind, stored }: ProfileFieldProps) {
  const { t } = useTranslation('settings');
  const save = useCommand('profile.update');
  const markSaved = useSettingsStore((state) => state.markSaved);
  const [draft, setDraft] = useState<string>();
  const saving = save.state === 'pending';
  const refused = save.state === 'error' && draft !== undefined;
  const field = `local-${kind}`;

  async function commit() {
    if (draft === undefined || saving) return;
    const text = draft.trim();
    if (text === stored || (kind === 'name' && !text)) {
      setDraft(undefined);
      return;
    }
    const patch = kind === 'name' ? { name: text } : { email: text || null };
    if (!(await save.run(patch))) return;
    setDraft(undefined);
    markSaved(id);
  }

  return (
    <SettingRow
      id={id}
      htmlFor={field}
      below={
        refused ? (
          <p id={`${field}-error`} role="alert" className="text-xs text-danger">
            {t(`profile.refused.${kind}`)}
          </p>
        ) : null
      }
    >
      <Input
        id={field}
        type={kind === 'email' ? 'email' : 'text'}
        autoComplete={kind}
        maxLength={kind === 'email' ? 254 : 80}
        value={draft ?? stored}
        readOnly={saving}
        invalid={refused}
        aria-describedby={refused ? `${field}-error` : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void commit();
          if (event.key === 'Escape') setDraft(undefined);
        }}
      />
    </SettingRow>
  );
}

export function ProfileSection() {
  const profile = useQuery('profile.get', {});
  if (profile.status !== 'ready' || !profile.data) return <QueryNotice query={profile} />;
  return (
    <SettingGroup id="localProfile">
      <ProfilePhoto user={profile.data} />
      <ProfileField id="displayName" kind="name" stored={profile.data.name} />
      <ProfileField id="localEmail" kind="email" stored={profile.data.email ?? ''} />
    </SettingGroup>
  );
}
