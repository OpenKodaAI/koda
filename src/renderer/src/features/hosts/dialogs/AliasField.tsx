import { useTranslation } from 'react-i18next';
import { Field, Select } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { platform } from '@/shared/lib/platform';
import type { SshAlias } from '../lib/draft';

const NONE = '-';

export interface AliasFieldProps {
  value: string;
  /** The `ssh` of this computer reads the file by itself, so nothing of the entry is left out. */
  isSystem: boolean;
  onPick: (alias: SshAlias | undefined) => void;
}

/** The entries of `~/.ssh/config`. What Koda does not support is said before the host is saved. */
export function AliasField({ value, isSystem, onPick }: AliasFieldProps) {
  const { t } = useTranslation('hosts');
  const { data, error } = useQuery('hosts.sshConfigAliases', {});
  const picked = data?.find(({ alias }) => alias === value);
  if (error)
    return (
      <p role="status" className="text-xs text-fg-muted">
        {translateMessage(error.messageRef)}
      </p>
    );
  if (!value && (!data || data.length === 0)) return null;
  const missing = value !== '' && data !== undefined && !picked;
  return (
    <div className="flex flex-col gap-1.5">
      <Field
        label={t('form.alias')}
        hint={t('form.aliasHint')}
        error={missing ? t('form.aliasMissing', { name: value }) : undefined}
      >
        <Select
          value={value || NONE}
          onValueChange={(next) => onPick(data?.find(({ alias }) => alias === next))}
          options={[
            { value: NONE, label: t('form.aliasNone') },
            ...(data ?? []).map(({ alias, hostName, user }) => ({
              value: alias,
              label: alias,
              description: user ? `${user}@${hostName}` : hostName,
            })),
            ...(value && !picked ? [{ value, label: value }] : []),
          ]}
        />
      </Field>
      {!isSystem && picked && picked.unsupported.length > 0 ? (
        <p role="alert" className="text-xs text-warning">
          {t('form.aliasUnsupported', { options: picked.unsupported.join(', ') })}{' '}
          {platform === 'win' ? null : t('form.aliasSystem')}
        </p>
      ) : null}
      {picked?.proxyJump ? (
        <p className="text-xs text-fg-muted">{t('form.aliasJump', { jump: picked.proxyJump })}</p>
      ) : null}
      {!isSystem && picked?.proxyCommand ? (
        <p className="text-xs text-fg-muted">{t('form.aliasProxy')}</p>
      ) : null}
    </div>
  );
}
