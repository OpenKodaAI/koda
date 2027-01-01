import { useTranslation } from 'react-i18next';
import type { OutputOf } from '@/services';
import { useHostName } from '@/features/hosts';
import { translateMessage } from '@/shared/i18n/translate-message';

type Summary = NonNullable<OutputOf<'mcp.getServer'>['consentSummary']>;
export function McpConsent({ summary }: { summary: Summary }) {
  const { t } = useTranslation('integrations');
  const nameOf = useHostName();
  const details = [
    [t('mcpPlace.label'), summary.host && nameOf(summary.host)],
    [t('mcpManage.cwd'), summary.cwd],
    [t('mcpDialog.env'), summary.envKeys.join(', ')],
    [t('mcpManage.sandboxHosts'), summary.sandboxHosts.join(', ')],
    [t('mcpManage.appOrigins'), summary.appOrigins.join(', ')],
    [t('mcpManage.integrity'), summary.integrity],
    [t('mcpManage.lockHash'), summary.lockHash],
    [t('mcpManage.lockedDependencies'), summary.lockedDependencies?.toString()],
    [t('mcpManage.authOrigins'), summary.authOrigins?.join(', ')],
  ];
  return (
    <section
      className="flex flex-col gap-2 rounded-lg bg-inset p-3 text-sm wrap-anywhere"
      aria-live="polite"
    >
      <h3 className="font-medium">{t('mcpManage.consent')}</h3>
      <code className="whitespace-pre-wrap">{summary.endpoint}</code>
      <p>{t(summary.sandboxed ? 'mcpManage.sandbox' : 'mcpManage.unsandboxed')}</p>
      {details.map(
        ([label, value]) =>
          value && (
            <p key={label}>
              <strong>{label}</strong> {value}
            </p>
          ),
      )}
      {summary.files.map((file) => (
        <code key={file.path}>
          {file.path} {file.sha256}
        </code>
      ))}
      {summary.statements.map((item, index) => (
        <p key={index} className="text-warning">
          {translateMessage(item)}
        </p>
      ))}
    </section>
  );
}
