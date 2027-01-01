import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { Field, Input, Textarea } from '@/design-system/primitives';
import { MascotStudio } from '../common/MascotStudio';
import { NAME_MAX, type CreationForm, type StepErrors } from '../lib/creation';
import { StepHeading } from './StepHeading';

export interface StepIdentityProps {
  form: CreationForm;
  errors: StepErrors;
  onChange: (changes: Partial<CreationForm>) => void;
  /** Just filled from a template: the fields are written in one after the other. */
  fresh?: boolean;
}

const written = stagger({ step: 0.06, delay: 0.05 });

export function StepIdentity({ form, errors, onChange, fresh = false }: StepIdentityProps) {
  const { t } = useTranslation('agents');
  const parent = useVariants(written);
  const item = useVariants(listItem);
  const error = (key: keyof CreationForm) =>
    errors[key] ? t(`create.errors.${errors[key]}`) : undefined;
  return (
    <div>
      <StepHeading title={t('create.identity.title')} />
      <motion.div
        className="flex flex-col gap-5"
        variants={parent}
        initial={fresh ? 'hidden' : false}
        animate="visible"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <motion.div variants={item}>
            <Field label={t('identity.name')} error={error('name')}>
              <Input
                value={form.name}
                maxLength={NAME_MAX + 8}
                placeholder={t('identity.namePlaceholder')}
                onChange={(event) => onChange({ name: event.target.value })}
              />
            </Field>
          </motion.div>
          <motion.div variants={item}>
            <Field label={t('identity.role')} error={error('role')}>
              <Input
                value={form.role}
                placeholder={t('identity.rolePlaceholder')}
                onChange={(event) => onChange({ role: event.target.value })}
              />
            </Field>
          </motion.div>
        </div>
        <motion.div variants={item}>
          <Field label={t('identity.description')} optional optionalLabel={t('common:optional')}>
            <Textarea
              autoGrow
              minRows={2}
              value={form.description}
              placeholder={t('identity.descriptionPlaceholder')}
              onChange={(event) => onChange({ description: event.target.value })}
            />
          </Field>
        </motion.div>
        <motion.div variants={item}>
          <MascotStudio
            preview={false}
            value={form.mascot}
            onChange={(mascot) => onChange({ mascot })}
            name={form.name || t('create.preview.unnamed')}
          />
        </motion.div>
      </motion.div>
    </div>
  );
}
