import { useTranslation } from 'react-i18next';
import { Field, RadioGroup, Select } from '@/design-system/primitives';
import type { HostDetailView } from '@/services';
import { platform } from '@/shared/lib/platform';
import { LOCAL_HOST, useHosts } from '../hooks/use-hosts';
import type { FieldsProps } from './SignInFields';

const DIRECT = '-';

/**
 * How the connection is made: by Koda or by the `ssh` of this computer, and through which host
 * (L24b §5.2). The `ssh` of Windows shares no connection between commands (R4867).
 */
export function WayFields({
  draft,
  host,
  onChange,
}: Pick<FieldsProps, 'draft' | 'onChange'> & { host: HostDetailView | undefined }) {
  const { t } = useTranslation('hosts');
  const { hosts } = useHosts();
  const others = hosts?.filter(({ id }) => id !== LOCAL_HOST && id !== host?.id) ?? [];
  const isSystem = draft.transport === 'system-ssh';
  return (
    <div className="flex flex-col gap-3">
      {/* A host that is set to it keeps the choice, also after the other way was picked. */}
      {platform !== 'win' || isSystem || host?.transport === 'system-ssh' ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-fg">{t('transport.label')}</span>
          <RadioGroup
            aria-label={t('transport.label')}
            value={draft.transport}
            onValueChange={(transport) =>
              // The file of the user names the jump hosts of their own `ssh` (R4866).
              onChange({ transport, ...(transport === 'system-ssh' ? { jumpHostId: '' } : {}) })
            }
            options={(['ssh2', 'system-ssh'] as const).map((value) => ({
              value,
              label: t(`transport.${value}`),
              description: t(`transport.${value}Hint`),
            }))}
          />
        </div>
      ) : null}
      {!isSystem && (others.length > 0 || draft.jumpHostId) ? (
        <Field label={t('form.jump')} hint={t('form.jumpHint')}>
          <Select
            value={draft.jumpHostId || DIRECT}
            onValueChange={(id) => onChange({ jumpHostId: id === DIRECT ? '' : id })}
            options={[
              { value: DIRECT, label: t('form.jumpNone') },
              ...others.map(({ id, name }) => ({ value: id as string, label: name })),
              ...(draft.jumpHostId && !others.some(({ id }) => id === draft.jumpHostId)
                ? [{ value: draft.jumpHostId, label: t('unknown') }]
                : []),
            ]}
          />
        </Field>
      ) : null}
    </div>
  );
}
