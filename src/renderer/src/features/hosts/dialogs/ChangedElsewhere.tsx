import { useTranslation } from 'react-i18next';
import type { HostDraft } from '../lib/draft';
import type { Elsewhere } from '../lib/edits';

const LABEL: Record<Exclude<keyof HostDraft, 'env' | 'passphrase' | 'password'>, string> = {
  name: 'form.name',
  alias: 'form.alias',
  address: 'form.address',
  port: 'form.port',
  username: 'form.username',
  auth: 'form.auth',
  keyPath: 'form.keyPath',
  transport: 'transport.label',
  jumpHostId: 'form.jump',
  defaultDir: 'form.defaultDir',
  mode: 'form.mode',
  concurrency: 'form.concurrency',
  agentForwarding: 'form.agentForwarding',
  keepConnected: 'form.keepConnected',
};

export interface ChangedElsewhereProps {
  changes: Elsewhere;
  /** A save waits because the host changed a moment ago. */
  moved: boolean;
}

/** Another window saved this host while the dialog was open (R5447). */
export function ChangedElsewhere({ changes, moved }: ChangedElsewhereProps) {
  const { t, i18n } = useTranslation('hosts');
  const list = (fields: Elsewhere['both'], variables: string[]) =>
    new Intl.ListFormat(i18n.language).format([
      ...fields.flatMap((field) => (field in LABEL ? [t(LABEL[field as keyof typeof LABEL])] : [])),
      ...variables.map((name) => t('elsewhere.variable', { name })),
    ]);
  const both = list(changes.both, changes.bothEnv);
  const theirs = list(changes.theirs, changes.theirsEnv);
  return (
    <>
      {both ? (
        <p role="alert" className="text-xs wrap-anywhere text-warning">
          {t('elsewhere.both', { fields: both })}
        </p>
      ) : null}
      {theirs ? (
        <p role="status" className="text-xs wrap-anywhere text-fg-secondary">
          {t('elsewhere.theirs', { fields: theirs })}
        </p>
      ) : null}
      {moved ? (
        <p role="alert" className="text-xs text-warning">
          {t('elsewhere.moved')}
        </p>
      ) : null}
    </>
  );
}
