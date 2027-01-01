import { useTranslation } from 'react-i18next';
import { Fold } from '@/design-system/primitives';
import { useDraft } from '../store/draft-context';
import { InstructionsEditor } from '../common/InstructionsEditor';
import { SectionFrame } from './SectionFrame';
import { InstructionHistory } from './InstructionHistory';

const tips = ['role', 'examples', 'boundaries', 'output'] as const;

export function InstructionsSection() {
  const { t } = useTranslation('agents');
  const instructions = useDraft((state) => state.draft.instructions);
  const set = useDraft((state) => state.set);

  return (
    <SectionFrame section="instructions">
      <InstructionsEditor
        value={instructions}
        onChange={(value) => set('instructions', value)}
        toolbarExtra={<InstructionHistory />}
        minHeightClassName="h-[420px]"
      />
      <Fold level={3} title={t('instructions.tips')}>
        <ul className="flex flex-col gap-2 text-sm text-fg-muted">
          {tips.map((tip) => (
            <li key={tip}>
              <span className="text-fg">{t(`instructions.tip.${tip}.title`)}</span>{' '}
              {t(`instructions.tip.${tip}.body`)}
            </li>
          ))}
        </ul>
      </Fold>
    </SectionFrame>
  );
}
