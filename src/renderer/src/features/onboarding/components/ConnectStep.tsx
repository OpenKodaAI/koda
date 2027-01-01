import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { useSubscription } from '@/features/providers';
import { MascotLoader } from '@/design-system/mascots';
import { fade, useVariants } from '@/design-system/motion';
import {
  PROVIDER_CHOICES,
  type OnboardingAction,
  type OnboardingState,
} from '../lib/onboarding-reducer';
import type { VaultGate } from '../lib/use-vault-gate';
import { KeyForm } from './KeyForm';
import { PassphraseCard } from './PassphraseCard';
import { ProviderCard } from './ProviderCard';
import { StepFrame } from './StepFrame';

export interface ConnectStepProps {
  state: OnboardingState;
  dispatch: (action: OnboardingAction) => void;
  onTest: (key: string) => Promise<boolean>;
  vault: VaultGate;
  onNext: () => void;
}

/**
 * Step 2: pick a provider, paste a key, test it. The vault comes first (L26 §4.1): no key field
 * shows until it can hold a key.
 */
export function ConnectStep({ state, dispatch, onTest, vault, onNext }: ConnectStepProps) {
  const { t } = useTranslation('onboarding');
  const variants = useVariants(fade);
  const copilot = useSubscription('copilot');
  const choices =
    copilot.ready || state.provider === 'copilot'
      ? [...PROVIDER_CHOICES, 'copilot' as const]
      : PROVIDER_CHOICES;
  const held = vault.state === 'passphrase' || vault.state === 'later';
  const connected = state.keyStatus === 'ok';
  return (
    <StepFrame
      title={t('connect.title')}
      line={held ? undefined : t('connect.description')}
      primaryLabel={t('continue')}
      primaryDisabled={!connected && vault.state !== 'later'}
      onPrimary={onNext}
      secondaryLabel={connected || vault.state === 'later' ? undefined : t('connect.later')}
      onSecondary={vault.state === 'passphrase' ? vault.later : onNext}
    >
      {vault.state === 'checking' ? (
        <MascotLoader variant="inline" className="py-8" />
      ) : vault.state === 'passphrase' || vault.state === 'later' ? (
        <div className="w-full max-w-sm">
          <PassphraseCard state={vault.state} onSubmit={vault.setPassphrase} />
        </div>
      ) : (
        <div className="flex w-full flex-col items-center">
          <div className="flex flex-wrap justify-center gap-x-2 gap-y-5">
            {choices.map((provider) => (
              <ProviderCard
                key={provider}
                provider={provider}
                selected={state.provider === provider}
                quiet={state.provider !== null && state.provider !== provider}
                connected={state.provider === provider && connected}
                disabled={state.keyStatus === 'testing'}
                onSelect={() => dispatch({ type: 'selectProvider', provider })}
              />
            ))}
          </div>
          {/* The place of the field is kept, so picking a provider moves nothing. */}
          <div className="flex min-h-32 w-full max-w-sm flex-col pt-7">
            {state.provider ? (
              <motion.div
                key={state.provider}
                variants={variants}
                initial="hidden"
                animate="visible"
              >
                <KeyForm
                  provider={state.provider}
                  state={state}
                  onKeyEdited={(filled) => dispatch({ type: 'keyEdited', filled })}
                  onBaseUrl={(baseUrl) => dispatch({ type: 'setBaseUrl', baseUrl })}
                  onTest={onTest}
                  dispatch={dispatch}
                />
              </motion.div>
            ) : null}
          </div>
        </div>
      )}
    </StepFrame>
  );
}
