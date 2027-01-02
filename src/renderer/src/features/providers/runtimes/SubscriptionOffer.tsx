import { useCallback, useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderBrand } from '@/domain';
import { Button } from '@/design-system/primitives';
import { agentCliOf, runCommand } from '@/services';
import { useLook } from '../lib/use-local-servers';
import { RuntimeMark } from './RuntimeMark';
import { useAccountDetail, useComputerAccounts } from './use-computer-accounts';

interface SubscriptionOfferProps {
  brand: ProviderBrand;
  onConnected?: () => void;
}

/**
 * The plan of a vendor as the way in (L04 §9 item 5): what this computer has of its program, and
 * one press for what is left to do. Shows nothing for a vendor without a program, or away from
 * the computer that would run it.
 */
export function SubscriptionOffer({ brand, onConnected }: SubscriptionOfferProps) {
  const { t } = useTranslation('providers');
  const id = useId();
  const kind = agentCliOf(brand);
  const { accounts, use, pending, issue, dialogs } = useComputerAccounts(() => onConnected?.());
  const detail = useAccountDetail();
  // Also when the person comes back from an installation of their own.
  useLook(
    useCallback(async () => (kind ? runCommand('runtimes.detect', { kind }) : undefined), [kind]),
  );
  const account = accounts.find((item) => item.kind === kind);
  if (!account) return null;
  const { name, state } = account;
  return (
    <section aria-labelledby={id} className="flex w-full flex-col gap-2.5 text-left">
      <h3 id={id} className="text-sm font-medium">
        {t('subscription.title')}
      </h3>
      <div className="flex min-h-13 items-center gap-3.5 rounded-xl bg-control px-4 py-3">
        <RuntimeMark kind={account.kind} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base text-fg">{name}</span>
          <span className="truncate text-sm text-fg-muted">{detail(account)}</span>
        </span>
        <Button
          variant="primary"
          loading={pending === account.kind}
          aria-label={`${t(`subscription.action.${state}`)} · ${name}`}
          onClick={() => use(account.kind)}
        >
          {t(`subscription.action.${state}`)}
        </Button>
      </div>
      <p className="text-sm text-fg-muted">
        {t(
          state === 'missing' || state === 'outdated'
            ? 'subscription.installHint'
            : 'subscription.hint',
          { name },
        )}
      </p>
      {issue ? (
        <p role="alert" className="text-sm text-danger">
          {issue}
        </p>
      ) : null}
      {dialogs}
    </section>
  );
}
