import { useTranslation } from 'react-i18next';
import type { OutputOf } from '@/services';
import { testAndConnect } from '../lib/onboarding-connect';
import type { OnboardingAction, OnboardingState } from '../lib/onboarding-reducer';
import type { VaultGate } from '../lib/use-vault-gate';
import { ConnectStep } from './ConnectStep';
import { ReadyStep } from './ReadyStep';
import { TeamStep } from './TeamStep';
import { WelcomeStep } from './WelcomeStep';

export interface StepBodyProps {
  state: OnboardingState;
  dispatch: (action: OnboardingAction) => void;
  starters: Starter[] | undefined;
  vault: VaultGate;
  /** Leaving the team step forward (`onboarding.createTeam`, L26 §5.9). */
  onTeamChosen: (team: Starter[]) => void;
  onFinish: () => void;
}

type Starter = OutputOf<'onboarding.starterTeam'>[number];

/** The current step: what it shows and where its button goes. */
export function StepBody({
  state,
  dispatch,
  starters,
  vault,
  onTeamChosen,
  onFinish,
}: StepBodyProps) {
  const { t } = useTranslation('onboarding');
  const next = () => dispatch({ type: 'next' });
  /** Step 2's Test (L26 §5.9); the key is passed through, never stored. */
  const test = async (key: string): Promise<boolean> => {
    const provider = state.provider;
    if (!provider) return false;
    dispatch({ type: 'testStart' });
    const outcome = await testAndConnect({
      provider,
      key,
      baseUrl: state.baseUrl,
      label:
        provider === 'ollama' ? t('providers:connection.title') : t('providers:connection.apiKey'),
      otherName: t('connect.other'),
    });
    dispatch({ type: 'testDone', outcome, provider });
    return outcome.status === 'ok';
  };
  const team = (starters ?? []).filter((starter) => state.team.includes(starter.id));

  switch (state.step) {
    case 0:
      return <WelcomeStep starters={starters} onNext={next} />;
    case 1:
      return (
        <ConnectStep state={state} dispatch={dispatch} onTest={test} vault={vault} onNext={next} />
      );
    case 2:
      return (
        <TeamStep
          starters={starters}
          selected={team.map(({ id }) => id)}
          onToggle={(id) => dispatch({ type: 'toggleTeammate', id })}
          onNext={() => {
            onTeamChosen(team);
            next();
          }}
        />
      );
    default:
      return <ReadyStep team={team} onOpen={onFinish} />;
  }
}
