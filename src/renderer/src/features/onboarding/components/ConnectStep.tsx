import { Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';
import { fadeUp, stagger, useVariants } from '@/design-system/motion';
import { Button } from '@/design-system/primitives';
import type { OnboardingAction, OnboardingState } from '../lib/onboarding-reducer';
import { useSources } from '../lib/use-sources';
import type { VaultGate } from '../lib/use-vault-gate';
import { KeyField } from './KeyField';
import { PassphraseCard } from './PassphraseCard';
import { SourceRow } from './SourceRow';
import { StepFrame } from './StepFrame';

export interface ConnectStepProps {
  state: OnboardingState;
  dispatch: (action: OnboardingAction) => void;
  vault: VaultGate;
  onNext: () => void;
}

const list = stagger({ step: 0.06 });

/**
 * Step 2: what the team thinks with. Koda has already looked on this computer, so one button uses
 * the best it found; one field takes a key or an address for the rest. The vault comes first
 * (L26 §4.1): nothing connects until it can hold a key.
 */
export function ConnectStep({ state, dispatch, vault, onNext }: ConnectStepProps) {
  const { t } = useTranslation('onboarding');
  const rows = useVariants(list);
  const enter = useVariants(fadeUp);
  const { sources, connected, issue, dialogs, tryKey, lookForOllama } = useSources(state, dispatch);
  const [more, setMore] = useState(false);

  if (vault.state === 'passphrase' || vault.state === 'later')
    return (
      <StepFrame
        title={t('vault.title')}
        line={vault.state === 'later' ? t('vault_later_permissions') : t('vault.description')}
        primaryLabel={t('continue')}
        primaryDisabled={vault.state !== 'later'}
        onPrimary={onNext}
        secondaryLabel={vault.state === 'later' ? undefined : t('connect.later')}
        onSecondary={vault.later}
      >
        {vault.state === 'passphrase' ? <PassphraseCard onSubmit={vault.setPassphrase} /> : null}
      </StepFrame>
    );

  const ready = sources.filter((source) => !source.install);
  const best = ready.find((source) => source.state !== 'connected');
  // A key in the field is the person's own choice, and its arrow is the button.
  const typing = state.keyFilled;
  const offer = connected || typing ? undefined : best;
  const field = !connected || more;
  return (
    <StepFrame
      title={
        connected
          ? t('connect.ready')
          : ready.length > 1
            ? t('connect.foundMany')
            : best
              ? t('connect.found', { name: best.name })
              : t('connect.title')
      }
      line={connected || best ? undefined : t('connect.description')}
      primaryLabel={offer ? t('connect.continueWith', { name: offer.name }) : t('continue')}
      primaryDisabled={!connected && (!offer || offer.state === 'busy')}
      onPrimary={() => (offer?.use ? offer.use() : onNext())}
      secondaryLabel={connected ? undefined : t('connect.later')}
      onSecondary={onNext}
    >
      {vault.state === 'checking' ? (
        <MascotLoader variant="inline" className="py-8" />
      ) : (
        <div className="flex w-full max-w-sm flex-col gap-6">
          {sources.length > 0 ? (
            <motion.ul
              variants={rows}
              initial="hidden"
              animate="visible"
              className="-mx-3 flex flex-col"
            >
              {sources.map((source) => (
                <SourceRow
                  key={source.id}
                  brand={source.brand}
                  name={source.name}
                  detail={source.detail}
                  state={source.state}
                  action={source.install}
                  onUse={source.use}
                />
              ))}
            </motion.ul>
          ) : null}
          {issue ? (
            <p role="alert" className="text-center text-sm text-danger">
              {issue}
            </p>
          ) : null}
          {field ? (
            <motion.div variants={enter} initial="hidden" animate="visible">
              <KeyField
                state={state}
                dispatch={dispatch}
                onTry={async (provider, key) => {
                  const ok = await tryKey(provider, key);
                  if (ok) setMore(false);
                  return ok;
                }}
                onLookForOllama={lookForOllama}
              />
            </motion.div>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="self-center"
              icon={<Plus strokeWidth={1.75} />}
              onClick={() => setMore(true)}
            >
              {t('connect.more')}
            </Button>
          )}
          {dialogs}
        </div>
      )}
    </StepFrame>
  );
}
