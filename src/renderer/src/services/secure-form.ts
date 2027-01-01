import { runCommand } from './data/hooks';
import { coreEntityId } from './legacy/fixture-ids';
import type { InputOf } from './procedures';

/**
 * The Secure Form path of L03 §5.4 for a key typed in the UI (L04 §5.2, L30 §5.9 row 18): a form
 * is opened, the value is submitted straight to the Core and only the form id comes back. The
 * value is a parameter of this call and nothing else: no store, reducer, cache entry or log holds
 * it, and `secrets.submitRequested` is `sensitive` (never queued or resent, L30 §5.4 rule 1).
 */

/** The form id (`sfm_…`) a provider command claims as `secretFormId`. */
export type SecretFormId = `sfm_${string}`;

const API_KEY_FIELD = {
  name: 'key',
  label: 'API key',
  labelKey: 'providers:connection.apiKey',
  kind: 'secret' as const,
  required: true,
  secretKind: 'api-key' as const,
};

type FormInput = Omit<InputOf<'secrets.createForm'>, 'idempotencyKey'>;

/** Opens a one-field form and submits `value` to it. Only the id of the form comes back. */
export async function submitSecret(value: string, input: FormInput): Promise<SecretFormId> {
  const form = await runCommand('secrets.createForm', input);
  try {
    await runCommand('secrets.submitRequested', { requestId: form.requestId, value });
  } catch (error) {
    await runCommand('secrets.cancelRequested', { requestId: form.requestId }).catch(() => {});
    throw error;
  }
  return form.requestId as SecretFormId;
}

/** A provider key. */
export function submitProviderKey(value: string, connectionId?: string): Promise<SecretFormId> {
  return submitSecret(value, {
    purposeKey: 'providers.add_key',
    fields: [API_KEY_FIELD],
    target: {
      kind: 'provider-credential',
      ...(connectionId ? { id: coreEntityId('prv', connectionId) } : {}),
    },
  });
}

/** The signing secret that a sender or a service chose (L18 §3.2). `id`: `aut_`, `rtn_` or `evs_`. */
export function submitWebhookSecret(value: string, id: string): Promise<SecretFormId> {
  return submitSecret(value, {
    purposeKey: 'automations.webhook_secret',
    fields: [
      {
        name: 'secret',
        label: 'Signing secret',
        labelKey: 'automations:form.secret',
        kind: 'secret',
        required: true,
        secretKind: 'webhook-secret',
      },
    ],
    target: { kind: 'automation', id },
  });
}

/** What a host needs to sign in and the secret values of its variables (L24b §3.1). */
export interface HostSecrets {
  passphrase?: string;
  password?: string;
  /** By the name of the variable. */
  env: Record<string, string>;
}

/**
 * Every secret of one host in one form. A new host has no id yet, so its form names none. The Core
 * keeps the form until `hosts.create` or `hosts.update` claims it, so a test can use it first.
 */
export async function submitHostSecrets(
  { passphrase, password, env }: HostSecrets,
  hostId?: string,
): Promise<SecretFormId | undefined> {
  const values: Record<string, string> = {
    ...(passphrase ? { passphrase } : {}),
    ...(password ? { password } : {}),
    ...Object.fromEntries(Object.entries(env).map(([key, value]) => [`env_${key}`, value])),
  };
  const names = Object.keys(values);
  if (names.length === 0) return undefined;
  const form = await runCommand('secrets.createForm', {
    purposeKey: 'hosts.secrets',
    fields: names.map((name) => ({
      name,
      label: name,
      kind: 'secret' as const,
      required: true,
      secretKind:
        name === 'passphrase'
          ? ('ssh-passphrase' as const)
          : name === 'password'
            ? ('password' as const)
            : ('env' as const),
    })),
    target: { kind: 'host', ...(hostId ? { id: hostId } : {}) },
  });
  try {
    await runCommand('secrets.submitRequested', { requestId: form.requestId, values });
  } catch (error) {
    await runCommand('secrets.cancelRequested', { requestId: form.requestId }).catch(() => {});
    throw error;
  }
  return form.requestId as SecretFormId;
}
