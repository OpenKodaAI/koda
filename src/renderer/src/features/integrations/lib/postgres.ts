import type { ConnectionOptions } from '@/services/integrations';

type PostgresOptions = NonNullable<ConnectionOptions['postgres']>;
export type TlsMode = NonNullable<PostgresOptions['tls']>;

export interface PostgresDraft {
  tls: TlsMode;
  timeout: string;
  host: string;
  port: string;
  confirmed: boolean;
}

export function initialPostgres(timeoutSeconds = 30): PostgresDraft {
  return {
    tls: 'verify-full',
    timeout: String(timeoutSeconds),
    host: '',
    port: '',
    confirmed: false,
  };
}

// Leave credential parsing and destination matching to Core. A pasted URI must
// never become public form state, even while the host field is being edited.
export function publicHost(text: string) {
  return /^[a-zA-Z0-9.:[\]_-]{1,253}$/.test(text) ? text : '';
}

function within(value: string, max: number) {
  return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max;
}

export function validTarget({ host, port }: PostgresDraft) {
  return !!publicHost(host) && within(port, 65535);
}

export function postgresOptions(draft: PostgresDraft): PostgresOptions | undefined {
  const { tls, timeout, host, port } = draft;
  if (!within(timeout, 300)) return;
  const timeoutSeconds = Number(timeout);
  if (tls === 'verify-full') return { tls, timeoutSeconds };
  if (!draft.confirmed || !validTarget(draft)) return;
  return { tls, timeoutSeconds, risk: { tls, host, port: Number(port) } };
}
