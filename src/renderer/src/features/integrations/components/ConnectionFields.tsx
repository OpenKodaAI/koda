import { useTranslation } from 'react-i18next';
import { Field, Input, Button, toast, Select } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { AccountView, ConnectMethod, CatalogueItem } from '@/services/integrations';
import { httpsLink } from '../lib/connection';

interface Props {
  method: ConnectMethod;
  integration: CatalogueItem;
  previous?: AccountView;
}
function shopOf(site?: string) {
  const url = httpsLink(site);
  return url?.hostname.match(/^([a-zA-Z0-9-]+)\.myshopify\.com$/)?.[1];
}

type Credential = NonNullable<ConnectMethod['fields']>[number];

const fieldNames: ReadonlySet<string> = new Set([
  'token',
  'apiKey',
  'email',
  'accountId',
  'clientSecret',
  'phoneNumberId',
  'appSecret',
]);

/** Where a person finds a value that nobody knows by heart. */
type Hint = 'credentials.phoneNumberIdHint' | 'credentials.appSecretHint';
const hints: ReadonlyMap<string, Hint> = new Map([
  ['phoneNumberId', 'credentials.phoneNumberIdHint'],
  ['appSecret', 'credentials.appSecretHint'],
]);

function fieldLabel(field: Credential, id: string) {
  if (field.label.key !== 'integrations.field') return field.label;
  if (field.name === 'account' && id === 'shopify') return { key: 'integrations.credentials.shop' };
  if (field.name === 'connectionString' && id === 'postgres')
    return { key: 'integrations.database.uri' };
  if (field.name === 'clientId') return { key: 'integrations.core.client' };
  if (fieldNames.has(field.name)) return { key: 'integrations.credentials.' + field.name };
  return field.label;
}

function CredentialField({
  field,
  id,
  previous,
}: {
  field: Credential;
  id: string;
  previous?: AccountView;
}) {
  const { t } = useTranslation('integrations');
  const shop = id === 'shopify' && field.name === 'account' && !field.secret;
  const store = shop ? shopOf(previous?.site) : undefined;
  const hint = shop ? 'credentials.shopHint' : hints.get(field.name);
  return (
    <Field label={translateMessage(fieldLabel(field, id))} hint={hint ? t(hint) : undefined}>
      <Input
        name={field.name}
        defaultValue={store}
        readOnly={!!store}
        required={field.required}
        type={field.secret ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
      />
    </Field>
  );
}

function Region({ integration, method, previous }: Props) {
  const { t } = useTranslation('integrations');
  const usOnly = integration.id === 'intercom' && method.type === 'oauth-mcp';
  const regions = integration.regions?.filter(({ id }) => !usOnly || id === 'us');
  if (!regions?.length) return null;
  return (
    <Field label={t('core.region')}>
      <Select
        name="region"
        disabled={!!previous?.region || usOnly}
        defaultValue={previous?.region ?? regions[0]?.id}
        options={regions.map(({ id, label }) => ({ value: id, label }))}
      />
    </Field>
  );
}

function needsCustomSite(id: string, method: ConnectMethod) {
  return (
    ['github', 'gitlab', 'datadog'].includes(id) &&
    method.type !== 'cli' &&
    !method.fields?.some((field) => field.name === 'baseUrl')
  );
}

export function ConnectionFields({ method, integration, previous }: Props) {
  const { t } = useTranslation('integrations');
  const guide = httpsLink(method.guideUrl);
  const fields = method.fields ?? [];
  return (
    <div className="flex flex-col gap-3">
      {method.detected ? <p>{method.detected}</p> : null}
      {method.scopes?.length ? (
        <p className="text-sm text-fg-muted">{method.scopes.join(', ')}</p>
      ) : null}
      {fields
        .filter((field) => !(field.name === 'region' && integration.regions?.length))
        .map((field) => (
          <CredentialField key={field.name} field={field} id={integration.id} previous={previous} />
        ))}
      {needsCustomSite(integration.id, method) ? (
        <Field label={t('core.baseUrl')}>
          <Input name="baseUrl" type="url" defaultValue={previous?.site} />
        </Field>
      ) : null}
      <Region integration={integration} method={method} previous={previous} />
      {guide ? (
        <Button asChild size="sm" variant="secondary">
          <a href={guide.href} target="_blank" rel="noreferrer">
            {t('core.guide')}
          </a>
        </Button>
      ) : null}
      {method.manifest ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(method.manifest ?? '');
              toast({ title: t('core.copied') });
            } catch {
              toast({ title: t('core.copyFailed'), tone: 'danger' });
            }
          }}
        >
          {t('core.manifest')}
        </Button>
      ) : null}
    </div>
  );
}
