import { ChevronDown, Lightbulb } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Collapsible } from '@/design-system/primitives';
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
      <Collapsible
        className="rounded-lg bg-inset"
        trigger={(open) => (
          <button
            type="button"
            className="flex h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-fg-secondary outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Lightbulb strokeWidth={1.75} className="size-4 text-warning" />
            <span className="flex-1 text-left">{t('instructions.tips')}</span>
            <ChevronDown
              strokeWidth={1.75}
              className={`size-4 text-fg-muted transition-transform duration-(--duration-base) ${open ? 'rotate-180' : ''}`}
            />
          </button>
        )}
      >
        <ul className="flex flex-col gap-2 px-3 pb-3 pl-9 text-sm text-fg-secondary">
          {tips.map((tip) => (
            <li key={tip} className="list-disc">
              <span className="font-medium text-fg">{t(`instructions.tip.${tip}.title`)}</span>{' '}
              {t(`instructions.tip.${tip}.body`)}
            </li>
          ))}
        </ul>
      </Collapsible>
    </SectionFrame>
  );
}
