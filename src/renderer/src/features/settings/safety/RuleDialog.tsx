import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GuardrailRule } from './types';
import { Checkbox, Dialog, Field, SegmentedControl, Select } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { changedFields } from '@/shared/lib/edits';
import { AgentSelect } from '../components/AgentSelect';
import type { AgentRow } from '../lib/use-agent-rows';
import { CommandError } from './CommandError';
import { DialogActions } from './DialogActions';
import { NEW_KINDS, newRuleDraft, ruleDraft, ruleFields, type RuleKind } from './rule-draft';
import { RuleKindFields } from './RuleKindFields';

export interface RuleDialogProps {
  /** The rule to change; leave it out for a new one. */
  rule?: GuardrailRule;
  agents: readonly AgentRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Adds or changes one rule. A refusal keeps what was typed. */
export function RuleDialog({ rule, agents, open, onOpenChange }: RuleDialogProps) {
  const { t } = useTranslation('settings');
  const form = useId();
  const [opened] = useState(() => (rule ? ruleDraft(rule) : newRuleDraft()));
  const [draft, setDraft] = useState(opened);
  const create = useCommand('guardrails.createRule');
  const update = useCommand('guardrails.updateRule');
  const command = rule ? update : create;
  const fields = ruleFields(draft, rule);
  const change = (patch: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...patch }));
  const kinds: readonly RuleKind[] = draft.kind === 'recipient' ? ['recipient'] : NEW_KINDS;

  const submit = async () => {
    if (!fields || command.state === 'pending') return;
    if (!rule) {
      if (await create.run({ rule: fields })) onOpenChange(false);
      return;
    }
    // Another window may have made it stricter meanwhile (R5448).
    const changed = changedFields(ruleFields(opened, rule) ?? {}, fields);
    if (Object.keys(changed).length === 0 || (await update.run({ ruleId: rule.id, rule: changed })))
      onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(rule ? 'safety.rule.editTitle' : 'safety.rule.addTitle')}
      closeLabel={t('common:actions.close')}
      footer={
        <DialogActions
          form={form}
          label={t(rule ? 'common:actions.save' : 'safety.rules.add')}
          pending={command.state === 'pending'}
          disabled={!fields}
          onCancel={() => onOpenChange(false)}
        />
      }
    >
      <form
        id={form}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SegmentedControl
          value={draft.effect}
          onValueChange={(effect) => change({ effect })}
          aria-label={t('safety.rule.effect')}
          options={(['ask', 'allow'] as const).map((value) => ({
            value,
            label: t(`safety.effect.${value}`),
          }))}
        />
        <Field label={t('safety.rule.agent')}>
          <AgentSelect
            agents={agents}
            value={draft.agentId}
            onChange={(agentId) => change({ agentId })}
            all={t('safety.allAgents')}
          />
        </Field>
        <Field label={t('safety.rule.kind')}>
          <Select<RuleKind>
            value={draft.kind}
            onValueChange={(kind) => change({ kind })}
            disabled={draft.kind === 'recipient'}
            options={kinds.map((value) => ({ value, label: t(`safety.rule.kinds.${value}`) }))}
          />
        </Field>
        <RuleKindFields draft={draft} onChange={change} />
        {draft.effect === 'allow' ? (
          <Checkbox
            label={t('safety.rule.unattended')}
            description={t('safety.rule.unattendedHint')}
            checked={draft.unattended}
            onCheckedChange={(checked) => change({ unattended: checked === true })}
          />
        ) : null}
        <CommandError error={command.error} />
      </form>
    </Dialog>
  );
}
