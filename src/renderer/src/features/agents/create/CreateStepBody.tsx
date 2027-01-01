import { AnimatePresence, motion, type Variants } from 'motion/react';
import { duration, ease } from '@/design-system/tokens';
import { useReducedMotion } from '@/shared/preferences';
import type { CreationForm, CreationStep, StepErrors } from '../lib/creation';
import { StepAbilities } from './StepAbilities';
import { StepBrain } from './StepBrain';
import { StepIdentity } from './StepIdentity';
import { StepReview } from './StepReview';
import { StepStart } from './StepStart';

export interface CreateStepBodyProps {
  step: CreationStep;
  form: CreationForm;
  errors: StepErrors;
  onChange: (changes: Partial<CreationForm>) => void;
  onReplace: (form: CreationForm) => void;
  onApplyTemplate: () => void;
  onEditStep: (step: CreationStep) => void;
  /** 1 when moving forward, -1 when going back: steps slide in from that side. */
  direction: 1 | -1;
  /** The fields were just filled by a template: write them in one after the other. */
  fresh: boolean;
  saveAsTemplate: boolean;
  onSaveAsTemplateChange: (value: boolean) => void;
}

/** A short slide in the direction of travel; the old step only fades. */
const travel: Variants = {
  hidden: (direction: number) => ({ opacity: 0, x: 12 * direction }),
  visible: { opacity: 1, x: 0, transition: { duration: duration.slow, ease: ease.out } },
  exit: { opacity: 0, transition: { duration: duration.fast, ease: ease.out } },
};

/** Reduced motion: the step simply swaps. */
const still: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0 } },
  exit: { opacity: 0, transition: { duration: 0 } },
};

/** The current step's form, slid in from the direction of travel. */
export function CreateStepBody(props: CreateStepBodyProps) {
  const reduced = useReducedMotion();
  const { step, form, errors, onChange } = props;
  return (
    <AnimatePresence mode="wait" initial={false} custom={props.direction}>
      <motion.div
        key={step}
        custom={props.direction}
        variants={reduced ? still : travel}
        initial="hidden"
        animate="visible"
        exit="exit"
      >
        {step === 'start' ? (
          <StepStart
            form={form}
            onReplace={props.onReplace}
            onApplyTemplate={props.onApplyTemplate}
          />
        ) : null}
        {step === 'identity' ? (
          <StepIdentity form={form} errors={errors} onChange={onChange} fresh={props.fresh} />
        ) : null}
        {step === 'brain' ? <StepBrain form={form} errors={errors} onChange={onChange} /> : null}
        {step === 'abilities' ? <StepAbilities form={form} onChange={onChange} /> : null}
        {step === 'review' ? (
          <StepReview
            form={form}
            errors={errors}
            onEditStep={props.onEditStep}
            saveAsTemplate={props.saveAsTemplate}
            onSaveAsTemplateChange={props.onSaveAsTemplateChange}
          />
        ) : null}
      </motion.div>
    </AnimatePresence>
  );
}
