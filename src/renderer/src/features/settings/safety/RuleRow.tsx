import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { GuardrailRule } from './types';
import { Badge, IconButton, Menu, MenuItem, Switch } from '@/design-system/primitives';
import { ruleFacts, rulePreview } from './rule-text';

export interface RuleRowProps {
  rule: GuardrailRule;
  agentName: string | undefined;
  onEdit: () => void;
  onEnable: (enabled: boolean) => void;
  onDelete: () => void;
}

const icon = { strokeWidth: 1.75 } as const;

/** One rule: what it matches in words, for whom, whether it holds, and how often it did. */
export function RuleRow({ rule, agentName, onEdit, onEnable, onDelete }: RuleRowProps) {
  const { t } = useTranslation('settings');
  const name = rulePreview(t, rule);
  return (
    <div className="flex items-start gap-3 py-3" data-rule={rule.id}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onEdit}
            aria-label={t('safety.rules.edit', { name })}
            className="min-w-0 rounded-sm text-left text-sm break-words text-fg outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {name}
          </button>
          {rule.status === 'invalid' ? (
            <Badge size="sm" tone="warning" dot>
              {t('safety.rules.invalid')}
            </Badge>
          ) : null}
        </div>
        <p className="text-xs text-fg-muted">{ruleFacts(t, rule, agentName).join(' · ')}</p>
      </div>
      <Switch
        checked={rule.enabled}
        onCheckedChange={onEnable}
        aria-label={t('safety.rules.enable', { name })}
      />
      <Menu
        align="end"
        trigger={
          <IconButton label={t('safety.rules.menu', { name })} size="sm">
            <Ellipsis {...icon} />
          </IconButton>
        }
      >
        <MenuItem icon={<Pencil {...icon} />} onSelect={onEdit}>
          {t('safety.edit')}
        </MenuItem>
        <MenuItem tone="danger" icon={<Trash2 {...icon} />} onSelect={onDelete}>
          {t('safety.delete')}
        </MenuItem>
      </Menu>
    </div>
  );
}
