import { AnimatePresence, motion, type Variants } from 'motion/react';
import { useEffect, useReducer, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { duration, ease, spring } from '@/design-system/tokens';
import { newCommandKey, useQuery, type OutputOf } from '@/services';
import { usePageTab } from '@/shared/layout';
import { useReducedMotion } from '@/shared/preferences';
import { initialOnboarding, onboardingReducer } from '../lib/onboarding-reducer';
import { createTeam, completeOnboarding } from '../lib/onboarding-commands';
import { useStarterText } from '../lib/use-starter-text';
import { useLookForPrograms } from '../lib/use-look-around';
import { useVaultGate } from '../lib/use-vault-gate';
import { StepBar } from './StepBar';
import { StepBody } from './StepBody';

const slide: Variants = {
  enter: (direction: number) => ({ opacity: 0, x: direction * 48 }),
  center: { opacity: 1, x: 0, transition: spring.page },
  exit: (direction: number) => ({
    opacity: 0,
    x: direction * -32,
    transition: { duration: duration.fast, ease: ease.out },
  }),
};

/** /welcome — three short steps on one quiet ground, without the app shell or a card. */
export function OnboardingPage() {
  const { t } = useTranslation('onboarding');
  usePageTab({ title: t('title') });
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const [state, dispatch] = useReducer(onboardingReducer, initialOnboarding);
  /** Where `onboarding.complete` sends the user; set once it answers (L26 §5.9). */
  const [landing, setLanding] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const starters = useQuery('onboarding.starterTeam', {});
  const vault = useVaultGate();
  const text = useStarterText();
  // By the second step the answer is there.
  useLookForPrograms();
  useEffect(() => {
    // A dialog that closes with the same key has already taken it.
    const back = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dispatch({ type: 'back' });
    };
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, []);
  // One key per onboarding run: a repeat of createTeam updates this run's team (L10 §5.10).
  const [runKey] = useState(newCommandKey);
  const leaving = landing !== null && !reduced;

  const finish = (skipped: boolean) => {
    if (finishing) return;
    setFinishing(true);
    void completeOnboarding(skipped).then((path) => {
      if (reduced) void navigate(path);
      else setLanding(path);
    });
  };
  const chooseTeam = (team: OutputOf<'onboarding.starterTeam'>) =>
    void createTeam(
      runKey,
      team.map((starter) => ({
        id: starter.id,
        name: text.name(starter),
        role: text.role(starter),
      })),
    );

  return (
    <motion.div
      className="relative flex h-full flex-col overflow-hidden bg-frame text-fg"
      animate={{ opacity: leaving ? 0 : 1 }}
      transition={{ duration: duration.slow, ease: ease.out }}
      onAnimationComplete={() => (landing === null ? undefined : void navigate(landing))}
    >
      <StepBar
        step={state.step}
        onBack={() => dispatch({ type: 'back' })}
        onGoto={(step) => dispatch({ type: 'goto', step })}
        onSkip={() => finish(true)}
        skipDisabled={finishing}
      />
      <main className="relative z-10 flex min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-6">
        {/* One height for every step, so the button stays where it was. */}
        <div className="m-auto flex min-h-[min(100%,37.5rem)] w-full max-w-[600px] flex-col">
          <AnimatePresence mode="wait" custom={state.direction} initial={false}>
            <motion.div
              key={state.step}
              custom={state.direction}
              variants={reduced ? undefined : slide}
              initial="enter"
              animate="center"
              exit="exit"
              className="flex flex-1 flex-col"
            >
              <StepBody
                state={state}
                dispatch={dispatch}
                starters={starters.data}
                vault={vault}
                onTeamChosen={chooseTeam}
                onFinish={() => finish(false)}
              />
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </motion.div>
  );
}
