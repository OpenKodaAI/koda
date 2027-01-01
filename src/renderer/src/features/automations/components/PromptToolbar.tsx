import { AtSign, Braces } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { conceptIcons, ICON_STROKE } from '@/design-system/icons';
import { Button, Menu, MenuItem } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { promptVariables } from '../lib/draft';
import { SKILL_PREFIX } from '../lib/prompt-tokens';

export interface PromptToolbarProps {
  /** Inserts text at the caret (over the selection). */
  onInsert: (snippet: string) => void;
  className?: string;
}

const SkillIcon = conceptIcons.skill;

/**
 * Quiet buttons under the instructions: insert a variable, mention an agent, add a skill. Three names
 * do not fit beside each other on a phone: the icons stay, and screen readers keep the names.
 */
export function PromptToolbar({ onInsert, className }: PromptToolbarProps) {
  const { t } = useTranslation('automations');
  return (
    <div className={cn('flex items-center gap-0.5', className)}>
      <Menu
        side="top"
        trigger={
          <Button
            size="sm"
            variant="ghost"
            icon={<Braces strokeWidth={ICON_STROKE} />}
            className="text-fg-muted"
          >
            <span className="max-sm:sr-only">{t('form.variables')}</span>
          </Button>
        }
      >
        {promptVariables.map((variable) => (
          <MenuItem key={variable} onSelect={() => onInsert(variable)}>
            <span className="font-mono text-xs">{variable}</span>
          </MenuItem>
        ))}
      </Menu>
      <Button
        size="sm"
        variant="ghost"
        icon={<AtSign strokeWidth={ICON_STROKE} />}
        className="text-fg-muted"
        onClick={() => onInsert('@')}
      >
        <span className="max-sm:sr-only">{t('mentions.mentionAgent')}</span>
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={<SkillIcon strokeWidth={ICON_STROKE} />}
        className="text-fg-muted"
        onClick={() => onInsert(`@${SKILL_PREFIX}`)}
      >
        <span className="max-sm:sr-only">{t('mentions.addSkill')}</span>
      </Button>
    </div>
  );
}
