import { Shield, ShieldCheck, ShieldOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HostSandbox } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/** Whether the commands of agents are kept in, and why not. */
export function useSandboxText(sandbox: HostSandbox | undefined): string {
  const { t } = useTranslation('hosts');
  if (!sandbox) return t('sandbox.unknown');
  return t(`sandbox.${sandbox.mechanism ?? 'none'}`);
}

/** The same with its sign, for a row. */
export function SandboxLabel({ sandbox }: { sandbox: HostSandbox | undefined }) {
  const text = useSandboxText(sandbox);
  const Icon = !sandbox ? Shield : sandbox.mechanism ? ShieldCheck : ShieldOff;
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
      {text}
    </span>
  );
}

/** `windows`: the reason of the Core speaks of a program that only Linux has. */
export function SandboxNotes({ sandbox, windows }: { sandbox: HostSandbox; windows: boolean }) {
  const { t } = useTranslation('hosts');
  return (
    <>
      {sandbox.mechanism === null ? (
        <p className="text-xs text-warning">
          {windows
            ? t('sandbox.windows')
            : sandbox.reasonKey
              ? translateMessage({ key: sandbox.reasonKey })
              : t('sandbox.noReason')}
        </p>
      ) : null}
      {sandbox.relay ? null : (
        <p className="text-xs text-warning">
          {t(sandbox.mechanism === null ? 'sandbox.noRelayOpen' : 'sandbox.noRelay')}
        </p>
      )}
    </>
  );
}
