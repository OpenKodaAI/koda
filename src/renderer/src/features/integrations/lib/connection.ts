import type {
  ConnectMethod,
  ConnectMode,
  ConnectionOptions,
  IntegrationAccountView,
} from '@/services/integrations';
import { KodaError } from '@/services/integrations';
import { runCommand } from '@/services/data/hooks';
import { postgresOptions, type PostgresDraft } from './postgres';
import { jiraSecret, jiraSite } from './jira';
import type { SecretFormId } from '@/services/secure-form';

export function httpsLink(value?: string) {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol === 'https:' && !url.username && !url.password) return url;
}

type Purpose = 'integrations.connect' | 'integrations.client' | 'integrations.apiCredential';
type Field = NonNullable<ConnectMethod['fields']>[number];

const eventToken: Field = {
  name: 'token',
  required: true,
  secret: true,
  label: { key: 'integrations.connect.apiKey' },
};

function readField(form: HTMLFormElement, name: string) {
  const control = form.elements.namedItem(name);
  if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement)) return '';
  const value = control.value;
  if (control instanceof HTMLInputElement && control.type === 'password') control.value = '';
  return value;
}

function requireOpen(signal?: AbortSignal) {
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
}
async function submitSecrets(
  id: string,
  purposeKey: Purpose,
  fields: Field[],
  form: HTMLFormElement,
  signal?: AbortSignal,
  read: (form: HTMLFormElement, name: string) => string = readField,
) {
  const values: Record<string, string> = Object.create(null);
  for (const field of fields) {
    const value = read(form, field.name);
    if (value) values[field.name] = value;
  }
  if (fields.some((field) => field.required && !values[field.name]))
    throw new KodaError('rpc.invalid_input');
  if (!Object.keys(values).length) return;
  const { requestId } = await runCommand('secrets.createForm', {
    purposeKey,
    target: { kind: 'integration-connect', id },
    fields: fields.map(({ name, required, label }) => ({
      name,
      required,
      label: name,
      labelKey: label.key,
      kind: 'secret',
      secretKind: 'api-key',
    })),
  });
  try {
    requireOpen(signal);
    await runCommand('secrets.submitRequested', { requestId, values });
    requireOpen(signal);
    return requestId as SecretFormId;
  } catch (error) {
    await cancel(requestId);
    throw error;
  }
}

async function cancel(requestId: string) {
  await runCommand('secrets.cancelRequested', { requestId: requestId as SecretFormId }).catch(
    () => {},
  );
}

const publicFields = [
  'clientId',
  'baseUrl',
  'region',
  'tenant',
  'project',
  'email',
  'account',
] as const;

function postgresDescriptor(method: ConnectMethod) {
  const { fields = [] } = method;
  if (method.type !== 'connection-string' || fields.length !== 1) return false;
  const [field] = fields;
  return field?.name === 'connectionString' && field.required && field.secret;
}

export function supported(method: ConnectMethod, id: string) {
  if (!method.available) return false;
  if (id === 'postgres') return postgresDescriptor(method);
  return (
    method.fields?.every(
      (field) => field.secret || publicFields.some((name) => field.name === name),
    ) !== false
  );
}

export async function openConnection(
  id: string,
  mode: ConnectMode,
  method: ConnectMethod,
  form: HTMLFormElement,
  signal?: AbortSignal,
  { database, secretFormId: taken }: { database?: PostgresDraft; secretFormId?: SecretFormId } = {},
) {
  requireOpen(signal);
  if (!supported(method, id)) throw new KodaError('rpc.invalid_input');
  const privateFields = method.fields?.filter((field) => field.secret) ?? [];
  const input = id === 'postgres' ? databaseOptions(database) : publicOptions(form, privateFields);
  const purpose = method.type === 'byo-oauth' ? 'integrations.client' : 'integrations.connect';
  // What the Core took from the clipboard is in its form already (L16 §5.1.1).
  const secretFormId = taken ?? (await submitSecrets(id, purpose, privateFields, form, signal));
  if (secretFormId) input.secretFormId = secretFormId;
  try {
    requireOpen(signal);
    return await runCommand('integrations.startConnect', { id, mode, method: method.type, input });
  } catch (error) {
    if (secretFormId) await cancel(secretFormId);
    throw error;
  }
}

/** Three inputs, one secret (R4281). An address that is no site of Jira gives no value. */
function readJira(form: HTMLFormElement): string {
  const site = jiraSite(readField(form, 'site'));
  const token = readField(form, 'token');
  return site && token ? jiraSecret(site, readField(form, 'email'), token) : '';
}

export async function saveEventKey(
  id: string,
  accountId: IntegrationAccountView['id'],
  form: HTMLFormElement | null,
) {
  const secretFormId = form
    ? await submitSecrets(
        accountId,
        'integrations.apiCredential',
        [eventToken],
        form,
        undefined,
        id === 'jira' ? readJira : readField,
      )
    : null;
  if (secretFormId === undefined) throw new KodaError('rpc.invalid_input');
  try {
    return await runCommand('integrations.setApiCredential', { id, accountId, secretFormId });
  } catch (error) {
    if (secretFormId) await cancel(secretFormId);
    throw error;
  }
}

function databaseOptions(draft?: PostgresDraft): ConnectionOptions {
  const postgres = draft && postgresOptions(draft);
  if (!postgres) throw new KodaError('rpc.invalid_input');
  return { postgres };
}

function publicOptions(form: HTMLFormElement, privateFields: Field[]) {
  const input: ConnectionOptions = {};
  for (const key of publicFields) {
    if (privateFields.some((field) => field.name === key)) continue;
    const value = readField(form, key).trim();
    if (key === 'baseUrl' && value) {
      const url = httpsLink(value);
      if (!url || url.search || url.hash) throw new KodaError('rpc.invalid_input');
    }
    if (value) input[key] = value;
  }
  return input;
}
