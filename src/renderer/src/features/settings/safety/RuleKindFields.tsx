import { useTranslation } from 'react-i18next';
import { Checkbox, Field, Input, SegmentedControl, Select } from '@/design-system/primitives';
import { ToolSelect } from './ToolSelect';
import type { PathAccess, RuleDraft } from './rule-draft';

export interface RuleKindFieldsProps {
  draft: RuleDraft;
  onChange: (patch: Partial<RuleDraft>) => void;
}

const code = { spellCheck: false, autoComplete: 'off', className: 'font-mono' } as const;

/** The fields of the chosen kind of rule: a command, files, a host or a tool. */
export function RuleKindFields({ draft, onChange }: RuleKindFieldsProps) {
  const { t } = useTranslation('settings');
  const access = (
    <Field label={t('safety.rule.access')}>
      <Select<PathAccess>
        value={draft.access}
        onValueChange={(value) => onChange({ access: value })}
        options={(['read', 'write', 'delete'] as const).map((value) => ({
          value,
          label: t(`safety.access.${value}`),
        }))}
      />
    </Field>
  );
  switch (draft.kind) {
    case 'command':
      return (
        <>
          <Field label={t('safety.rule.command')} hint={t('safety.rule.commandHint')}>
            <Input
              {...code}
              value={draft.command}
              placeholder="npm test"
              onChange={(event) => onChange({ command: event.target.value })}
            />
          </Field>
          <Checkbox
            label={t('safety.rule.anyRest')}
            description={t('safety.rule.anyRestHint')}
            checked={draft.anyRest}
            onCheckedChange={(checked) => onChange({ anyRest: checked === true })}
          />
        </>
      );
    case 'path':
      return (
        <>
          <Field label={t('safety.rule.glob')} hint={t('safety.rule.globHint')}>
            <Input
              {...code}
              value={draft.glob}
              placeholder="~/projects/**/*.md"
              onChange={(event) => onChange({ glob: event.target.value })}
            />
          </Field>
          {access}
        </>
      );
    case 'literal_path':
      return (
        <>
          <Field label={t('safety.rule.path')}>
            <Input
              {...code}
              value={draft.path}
              onChange={(event) => onChange({ path: event.target.value })}
            />
          </Field>
          <SegmentedControl
            value={draft.scope}
            onValueChange={(scope) => onChange({ scope })}
            aria-label={t('safety.rule.scope')}
            options={(['file', 'directory'] as const).map((value) => ({
              value,
              label: t(`safety.rule.scopes.${value}`),
            }))}
          />
          {access}
        </>
      );
    case 'host':
      return (
        <Field label={t('safety.rule.host')} hint={t('safety.rule.hostHint')}>
          <Input
            {...code}
            value={draft.host}
            placeholder="api.example.com"
            onChange={(event) => onChange({ host: event.target.value })}
          />
        </Field>
      );
    case 'tool':
      return (
        <Field label={t('safety.rule.tool')}>
          <ToolSelect value={draft.toolName} onChange={(toolName) => onChange({ toolName })} />
        </Field>
      );
    case 'recipient':
      return <p className="text-xs text-fg-muted">{t('safety.rule.recipientFixed')}</p>;
  }
}
