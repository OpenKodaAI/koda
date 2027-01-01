import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Select } from '@/design-system/primitives';
import { useQuery, type AgentView } from '@/services';
import { SettingRow } from './SettingRow';

type Choice = NonNullable<AgentView['browserProfile']>;

/**
 * Whose sign-ins the browser of the agent has (L23 §5.2): its own, the shared ones, or a named
 * profile. A profile that is gone stays as the choice until the person picks another; the Core uses
 * the agent's own one meanwhile.
 */
export function BrowserProfileSelect({
  value,
  onChange,
}: {
  value: AgentView['browserProfile'];
  onChange: (value: Choice) => void;
}) {
  const { t } = useTranslation('agents');
  const profiles = useQuery('browser.profiles.list', {});
  const named = (profiles.data ?? []).flatMap(({ id, kind, name }) =>
    kind === 'named' && name ? [{ value: id as Choice, label: name }] : [],
  );
  const options = [
    { value: 'own' as Choice, label: t('permissions.browser.own') },
    { value: 'shared' as Choice, label: t('permissions.browser.shared') },
    ...named,
  ];
  const known = value === undefined || options.some((option) => option.value === value);
  if (!known)
    options.push({
      value,
      label: t(profiles.data ? 'permissions.browser.gone' : 'permissions.browser.unknown'),
    });
  return (
    <div className="rounded-lg border border-line bg-surface">
      <SettingRow
        // On a phone the note has the width of the row and the choice comes under it.
        className="max-sm:flex-wrap max-sm:[&>div:first-of-type]:basis-[calc(100%-2rem)] max-sm:[&>div:last-of-type]:pl-8"
        icon={<Globe strokeWidth={1.75} />}
        title={t('permissions.browser.title')}
        info={t('permissions.browser.description')}
        description={t(
          value === 'shared'
            ? 'permissions.browser.sharedNote'
            : value === 'own'
              ? 'permissions.browser.ownNote'
              : known
                ? 'permissions.browser.namedNote'
                : 'permissions.browser.goneNote',
        )}
        control={
          <Select<Choice>
            className="w-44"
            {...(value ? { value } : {})}
            disabled={value === undefined}
            onValueChange={onChange}
            options={options}
            aria-label={t('permissions.browser.title')}
          />
        }
      />
    </div>
  );
}
