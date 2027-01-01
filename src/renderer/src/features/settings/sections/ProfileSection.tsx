import type { OutputOf } from '@/services';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@/design-system/primitives';
import { useQuery, useCommand } from '@/services';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { ProfilePhoto } from './ProfilePhoto';

type User = OutputOf<'profile.get'>;
function profilePatch(user: User, name: string | undefined, email: string | undefined) {
  return {
    ...(name !== undefined && name !== user.name ? { name: name.trim() } : {}),
    ...(email !== undefined && email !== (user.email ?? '') ? { email: email.trim() || null } : {}),
  };
}

function ProfileFields({ user }: { user: User }) {
  const { t } = useTranslation('settings');
  const save = useCommand('profile.update');
  const [name, setName] = useState<string>();
  const [email, setEmail] = useState<string>();
  const pending = save.state === 'pending';
  const patch = profilePatch(user, name, email);
  const dirty = Object.keys(patch).length > 0;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !dirty) return;
    const updated = await save.run(patch);
    if (updated) {
      setName(undefined);
      setEmail(undefined);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingRow id="displayName" htmlFor="local-name">
        <Input
          id="local-name"
          autoComplete="name"
          required
          maxLength={80}
          value={name ?? user.name}
          disabled={pending}
          onChange={(event) => setName(event.target.value)}
        />
      </SettingRow>
      <SettingRow id="localEmail" htmlFor="local-email">
        <Input
          id="local-email"
          autoComplete="email"
          type="email"
          maxLength={254}
          value={email ?? user.email ?? ''}
          disabled={pending}
          onChange={(event) => setEmail(event.target.value)}
        />
      </SettingRow>
      <div className="flex items-center justify-end gap-2 py-2">
        {save.state === 'error' && (
          <span className="text-xs text-danger" role="alert">
            {t('profile.saveFailed')}
          </span>
        )}
        {save.state === 'saved' && !dirty && (
          <span role="status" className="text-xs text-fg-muted">
            {t('saved')}
          </span>
        )}
        <Button type="submit" disabled={pending || !dirty || !(name ?? user.name).trim()}>
          {t('profile.save')}
        </Button>
      </div>
    </form>
  );
}

export function ProfileSection() {
  const profile = useQuery('profile.get', {});
  if (profile.status !== 'ready' || !profile.data) return <QueryNotice query={profile} />;
  return (
    <SettingGroup id="localProfile">
      <ProfilePhoto user={profile.data} />
      <ProfileFields user={profile.data} />
    </SettingGroup>
  );
}
