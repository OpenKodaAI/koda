import { useTranslation } from 'react-i18next';
import type { PairingProgress } from '@/services';
import type { DeviceScope, Lifetime } from '../lib/text';
import { LifetimeSelect } from './LifetimeSelect';
import { ScopeFields } from './ScopeFields';

export interface ClaimedStepProps {
  progress: PairingProgress;
  scopes: DeviceScope[];
  offered?: readonly DeviceScope[];
  onScopes: (scopes: DeviceScope[]) => void;
  lifetime: Lifetime;
  onLifetime: (days: Lifetime) => void;
}

/** A device asks. The digits prove that it is the one in the hand of the person. */
export function ClaimedStep({
  progress,
  scopes,
  offered,
  onScopes,
  lifetime,
  onLifetime,
}: ClaimedStepProps) {
  const { t } = useTranslation('remote');
  const digits = progress.sas ?? '';
  return (
    <>
      <div className="flex flex-col items-center gap-1 text-center">
        <p className="text-sm wrap-anywhere text-fg-secondary">
          {progress.name ?? t('unnamed')} · {t(`platform.${progress.platform ?? 'other'}`)}
        </p>
        <p
          role="status"
          aria-label={t('pair.digits', { digits: digits.split('').join(' ') })}
          className="font-mono text-2xl font-semibold tracking-widest text-fg"
        >
          {digits.slice(0, 3)} {digits.slice(3)}
        </p>
      </div>
      <ScopeFields value={scopes} {...(offered ? { offered } : {})} onChange={onScopes} />
      <LifetimeSelect label={t('lifetime.label')} value={lifetime} onChange={onLifetime} />
    </>
  );
}
