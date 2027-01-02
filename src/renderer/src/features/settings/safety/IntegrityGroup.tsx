import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import type { GuardrailsState } from './types';
import { Button } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { GroupNotice } from './GroupNotice';

type Integrity = GuardrailsState['integrity'];

/** What was changed outside Koda and put back, for the person to review (L09 §5.19). */
export function IntegrityGroup() {
  const { t } = useTranslation('settings');
  const state = useQuery('guardrails.state', {});
  const review = useCommand('guardrails.reviewIntegrity');
  const integrity = state.data?.integrity;
  // The inbox item about a change opens here (L25 §5.2).
  const asked = useSearchParams()[0].get('show') === 'integrity';
  const loaded = state.data !== undefined;
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked && loaded) place.current?.scrollIntoView({ block: 'center' });
  }, [asked, loaded]);
  const table = (name: string) =>
    t(`safety.integrity.tables.${name}`, { defaultValue: t('safety.integrity.tables.other') });

  const answer = async (input: { reviewed: true } | { confirmAnchor: true }) => {
    if (await review.run(input)) await state.refetch();
  };
  const button = (input: { reviewed: true } | { confirmAnchor: true }, label: string) => (
    <Button
      size="sm"
      variant="secondary"
      loading={review.state === 'pending'}
      onClick={() => void answer(input)}
    >
      {label}
    </Button>
  );
  const rows = (items: Integrity['resets'] | NonNullable<Integrity['anchorUnconfirmed']>) => (
    <ul className="flex flex-col gap-1.5">
      {items.map((row) => (
        <li key={`${row.table}:${row.id}`} className="text-xs text-fg-secondary">
          {table(row.table)} <span className="font-mono break-all text-fg-muted">{row.id}</span>
          {'cause' in row
            ? ` · ${t(`safety.integrity.causes.${row.cause}`, {
                defaultValue: t('safety.integrity.causes.other'),
              })}`
            : null}
        </li>
      ))}
    </ul>
  );
  const pending = Boolean(integrity && (integrity.reviewPending || integrity.resets.length > 0));

  return (
    <div ref={place}>
      <SettingGroup untitled id="integrity" tone={pending ? 'danger' : 'default'}>
        <GroupNotice query={state}>
          <SettingRow
            id="integrityReview"
            description={
              <p className="text-xs text-fg-muted">
                {t(
                  integrity?.reviewPending
                    ? 'safety.integrity.capped'
                    : pending
                      ? 'safety.integrity.reset'
                      : 'safety.integrity.fine',
                )}
              </p>
            }
            below={integrity?.resets.length ? rows(integrity.resets) : null}
          >
            {pending ? button({ reviewed: true }, t('safety.integrity.reviewed')) : null}
          </SettingRow>
          {integrity?.anchorUnconfirmed ? (
            <SettingRow
              id="integrityAnchor"
              description={
                <p className="text-xs text-fg-muted">
                  {t('safety.integrity.anchor')}{' '}
                  {translateMessage({ key: 'guardrails.anchor_unconfirmed.stricter_removed' })}
                </p>
              }
              below={integrity.anchorUnconfirmed.length ? rows(integrity.anchorUnconfirmed) : null}
            >
              {button({ confirmAnchor: true }, t('safety.integrity.confirmAnchor'))}
            </SettingRow>
          ) : null}
        </GroupNotice>
      </SettingGroup>
    </div>
  );
}
