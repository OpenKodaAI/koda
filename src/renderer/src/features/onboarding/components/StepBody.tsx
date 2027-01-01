import type { OutputOf } from '@/services';
import type { OnboardingAction, OnboardingState } from '../lib/onboarding-reducer';
import type { VaultGate } from '../lib/use-vault-gate';
import { ConnectStep } from './ConnectStep';
import { ReadyStep } from './ReadyStep';
import { TeamStep } from './TeamStep';

export interface StepBodyProps {
  state: OnboardingState;
  dispatch: (action: OnboardingAction) => void;
  starters: Starter[] | undefined;
  vault: VaultGate;
  /** Leaving the connect step forward (`onboarding.createTeam`, L26 §5.9). */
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
  const next = () => dispatch({ type: 'next' });
  const team = (starters ?? []).filter((starter) => state.team.includes(starter.id));

  switch (state.step) {
    case 0:
      return (
        <TeamStep
          starters={starters}
          selected={team.map(({ id }) => id)}
          onToggle={(id) => dispatch({ type: 'toggleTeammate', id })}
          onNext={next}
        />
      );
    case 1:
      return (
        <ConnectStep
          state={state}
          dispatch={dispatch}
          vault={vault}
          onNext={() => {
            // Only now: the team is made with the model that this step may have connected.
            onTeamChosen(team);
            next();
          }}
        />
      );
    default:
      return <ReadyStep team={team} onOpen={onFinish} />;
  }
}
