import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GuardrailRule } from './types';
import { Button, ConfirmDialog } from '@/design-system/primitives';
import { useCommand, usePagedQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { useAgentRows } from '../lib/use-agent-rows';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { GroupNotice } from './GroupNotice';
import { PendingRule } from './PendingRule';
import { RuleDialog } from './RuleDialog';
import { RuleRow } from './RuleRow';
import { rulePreview } from './rule-text';

/** What agents may do without asking, and what always asks (L09 §5.7). */
export function RulesGroup() {
  const { t } = useTranslation('settings');
  const rules = usePagedQuery('guardrails.rules', {});
  const agents = useAgentRows() ?? [];
  const update = useCommand('guardrails.updateRule');
  const drop = useCommand('guardrails.deleteRule');
  /** Which rule the editor shows; the number gives each opening a fresh draft. */
  const [editor, setEditor] = useState<{ rule?: GuardrailRule; open: boolean; turn: number }>({
    open: false,
    turn: 0,
  });
  const [removing, setRemoving] = useState<{ rule: GuardrailRule; open: boolean }>();
  const addButton = useDialogTrigger(editor.open && !editor.rule);

  const edit = (rule?: GuardrailRule) =>
    setEditor(({ turn }) => ({ ...(rule ? { rule } : {}), open: true, turn: turn + 1 }));
  const nameOf = (rule: GuardrailRule) => agents.find(({ id }) => id === rule.agentId)?.view.name;
  const waiting = rules.items.filter((rule) => rule.status === 'pending_confirmation');
  const others = rules.items.filter((rule) => rule.status !== 'pending_confirmation');

  return (
    <>
      <SettingGroup
        id="guardrailRules"
        description={t('safety.rules.intro')}
        action={
          rules.status === 'ready' ? (
            <Button
              ref={addButton}
              size="sm"
              variant="secondary"
              icon={<Plus strokeWidth={1.75} />}
              onClick={() => edit()}
            >
              {t('safety.rules.add')}
            </Button>
          ) : null
        }
      >
        <GroupNotice query={rules}>
          {waiting.map((rule) => (
            <PendingRule key={rule.id} rule={rule} agentName={nameOf(rule)} />
          ))}
          {others.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              agentName={nameOf(rule)}
              onEdit={() => edit(rule)}
              onEnable={(enabled) => void update.run({ ruleId: rule.id, rule: { enabled } })}
              onDelete={() => setRemoving({ rule, open: true })}
            />
          ))}
          {rules.items.length === 0 ? (
            <p className="py-4 text-sm text-fg-muted">{t('safety.rules.empty')}</p>
          ) : null}
          {rules.hasMore ? (
            <div className="py-3">
              <Button size="sm" variant="ghost" onClick={() => void rules.fetchNext()}>
                {t('safety.more')}
              </Button>
            </div>
          ) : null}
        </GroupNotice>
      </SettingGroup>
      <RuleDialog
        key={editor.turn}
        {...(editor.rule ? { rule: editor.rule } : {})}
        agents={agents}
        open={editor.open}
        onOpenChange={(open) => setEditor((now) => ({ ...now, open }))}
      />
      {removing ? (
        <ConfirmDialog
          open={removing.open}
          onOpenChange={(open) => setRemoving({ ...removing, open })}
          title={t('safety.rules.deleteTitle')}
          description={rulePreview(t, removing.rule)}
          confirmLabel={t('safety.delete')}
          cancelLabel={t('common:actions.cancel')}
          onConfirm={async () => {
            await drop.run({ ruleId: removing.rule.id });
          }}
        />
      ) : null}
    </>
  );
}
