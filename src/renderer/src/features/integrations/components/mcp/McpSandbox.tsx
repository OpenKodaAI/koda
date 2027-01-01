import { useTranslation } from 'react-i18next';
import { Field, Switch, TagInput } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { useRemoteHost } from '@/features/hosts';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { McpDraft } from '../../lib/mcp';

/** Why the sandbox cannot be used where the server runs, and nothing while it can (L15 §5.4). */
export function useNoSandbox(hostId: string): string | undefined {
  const { t } = useTranslation('integrations');
  const guards = useQuery('guardrails.state', {});
  const host = useRemoteHost(hostId);
  if (host) {
    // A host that was never looked at may have one. The review asks the host.
    if (!host.sandbox || host.sandbox.mechanism !== null) return undefined;
    if (host.platform === 'windows') return t('mcpPlace.noSandboxWindows');
    const { reasonKey } = host.sandbox;
    return reasonKey ? translateMessage({ key: reasonKey }) : t('mcpPlace.noSandbox');
  }
  const local = guards.data?.sandbox.find((row) => row.target === 'local');
  if (!local || local.status === 'active') return undefined;
  if (local.reasonKey) return translateMessage({ key: local.reasonKey });
  return t(local.status === 'unsandboxed' ? 'mcpPlace.noSandboxWindows' : 'mcpPlace.noSandbox');
}

interface Props {
  draft: McpDraft;
  set: (patch: Partial<McpDraft>) => void;
}

/** The sandbox, and what a sandbox or a container may reach. */
export function McpSandbox({ draft, set }: Props) {
  const { t } = useTranslation('integrations');
  const reason = useNoSandbox(draft.hostId);
  const docker = draft.kind === 'oci';
  return (
    <>
      <Switch
        checked={draft.sandbox}
        disabled={reason !== undefined && !draft.sandbox}
        label={t('mcpManage.sandbox')}
        onCheckedChange={(sandbox) => set({ sandbox })}
      />
      {reason ? (
        <p className="text-xs text-fg-muted">
          {reason} {docker ? null : t('mcpPlace.useDocker')}
        </p>
      ) : null}
      {draft.sandbox || docker || draft.sandboxHosts.length > 0 ? (
        <Field label={t('mcpManage.sandboxHosts')} hint={t('mcpPlace.reachHint')}>
          <TagInput
            value={draft.sandboxHosts}
            onValueChange={(sandboxHosts) => set({ sandboxHosts })}
            max={128}
            placeholder="api.example.com"
            validate={(name) => /^[a-zA-Z0-9.-]+$/.test(name)}
            removeLabel={(name) => t('mcpPlace.removeEntry', { name })}
          />
        </Field>
      ) : null}
    </>
  );
}
