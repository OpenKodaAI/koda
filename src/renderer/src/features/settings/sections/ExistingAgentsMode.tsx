import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, toast } from '@/design-system/primitives';
import type { PermissionMode } from '@/domain';
import { runCommand } from '@/services';
import { useAgentRows } from '../lib/use-agent-rows';

/**
 * The default mode is for agents that are made from now on. This says how many agents have another
 * one and gives it to them too, because a person who sets it expects that of them (L10 §5.1).
 */
export function ExistingAgentsMode({ mode }: { mode: PermissionMode }) {
  const { t } = useTranslation('settings');
  const others = useAgentRows()?.filter(({ view }) => view.permissions.mode !== mode) ?? [];
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  if (others.length === 0) return null;
  const params = { count: others.length, mode: t(`common:permission.${mode}`) };

  const apply = async () => {
    setSaving(true);
    try {
      // One after the other: the first refusal (a locked vault) is the answer for all of them.
      for (const { id, view } of others)
        await runCommand('agents.update', { id, rev: view.rev, patch: { permissions: { mode } } });
      toast({ title: t('permissionDefault.applied', params) });
    } catch {
      // The command has told the person why, and the line still counts the agents that are left.
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p className="text-xs text-fg-muted">{t('permissionDefault.others', params)}</p>
      <Button size="sm" variant="secondary" loading={saving} onClick={() => setAsking(true)}>
        {t('permissionDefault.apply')}
      </Button>
      <ConfirmDialog
        open={asking}
        tone="neutral"
        onOpenChange={setAsking}
        title={t('permissionDefault.title', params)}
        description={t(
          mode === 'full-access' ? 'permissionDefault.full' : 'permissionDefault.confirm',
          params,
        )}
        confirmLabel={t('permissionDefault.apply')}
        cancelLabel={t('common:actions.cancel')}
        closeLabel={t('common:actions.close')}
        onConfirm={() => void apply()}
      />
    </div>
  );
}
