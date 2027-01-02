import { useTranslation } from 'react-i18next';
import { Field, Input, Link, Select } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { AccountView, ConnectMethod, CatalogueItem } from '@/services/integrations';
import { httpsLink } from '../lib/connection';
import { AppSetup } from './AppSetup';
import { GithubNotice } from './GithubNotice';

interface Props {
  method: ConnectMethod;
  integration: CatalogueItem;
  previous?: AccountView;
  /** A browser sign-in that needs no app of one's own is open too. */
  optional?: boolean;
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
  const regions = integration.regions?.filter(
    ({ mcp }) => method.type !== 'oauth-mcp' || mcp !== false,
  );
  if (!regions?.length) return null;
  return (
    <Field label={t('core.region')}>
      <Select
        name="region"
        disabled={!!previous?.region || regions.length === 1}
        defaultValue={previous?.region ?? regions[0]?.id}
        options={regions.map(({ id, label }) => ({ value: id, label }))}
      />
    </Field>
  );
}

function needsCustomSite(id: string, method: ConnectMethod) {
  return (
    ['github', 'gitlab'].includes(id) &&
    method.type !== 'cli' &&
    !method.fields?.some((field) => field.name === 'baseUrl')
  );
}

const inBrowser: ReadonlySet<string> = new Set(['oauth-mcp', 'oauth-pkce', 'byo-oauth']);

export function ConnectionFields({ method, integration, previous, optional = false }: Props) {
  const { t } = useTranslation('integrations');
  const guide = httpsLink(method.guideUrl);
  const fields = method.fields ?? [];
  const steps = !!method.setup?.length;
  return (
    <div className="flex flex-col gap-4 pt-2 empty:hidden">
      {method.detected ? <p>{method.detected}</p> : null}
      {steps ? <AppSetup integration={integration} method={method} optional={optional} /> : null}
      {fields
        .filter((field) => !(field.name === 'region' && integration.regions?.length))
        .map((field) => (
          <CredentialField key={field.name} field={field} id={integration.id} previous={previous} />
        ))}
      {needsCustomSite(integration.id, method) ? (
        <Field label={t('core.baseUrl')} hint={t('core.baseUrlHint', { name: integration.name })}>
          <Input name="baseUrl" type="url" defaultValue={previous?.site} />
        </Field>
      ) : null}
      <Region integration={integration} method={method} previous={previous} />
      {integration.id === 'github' && method.type === 'device' ? <GithubNotice ahead /> : null}
      {inBrowser.has(method.type) ? (
        <p className="text-sm text-fg-muted">{t('core.nextBrowser')}</p>
      ) : null}
      {guide && (steps || fields.length) ? (
        <Link href={guide.href} external variant="muted" className="self-start text-sm">
          {t('core.guide')}
        </Link>
      ) : null}
    </div>
  );
}
