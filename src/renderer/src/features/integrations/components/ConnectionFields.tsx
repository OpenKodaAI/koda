import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { Collapsible, Field, Input, Button, Link, Select } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { AccountView, ConnectMethod, CatalogueItem } from '@/services/integrations';
import { httpsLink } from '../lib/connection';
import { regionsFor } from '../lib/methods';
import { GithubNotice } from './GithubNotice';
import { SetupSteps } from './SetupSteps';

interface Props {
  method: ConnectMethod;
  integration: CatalogueItem;
  previous?: AccountView;
}
interface FieldsProps extends Props {
  /** The field whose secret the Core holds already. */
  taken?: string;
  onForget: () => void;
  /** A page of the service opens. */
  onOpen: () => void;
  /** Koda takes what the person copies there. */
  takes: boolean;
}
/** One console of Google serves these four entries. */
const atGoogle: ReadonlySet<string> = new Set([
  'gmail',
  'google-calendar',
  'google-drive',
  'youtube',
]);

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
  const regions = regionsFor(integration, method);
  if (!regions.length) return null;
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

/** Few people run a GitHub or GitLab of their own, so the address stays out of the way. */
function OwnServer({ site }: { site?: string }) {
  const { t } = useTranslation('integrations');
  return (
    <Collapsible
      defaultOpen={!!site}
      trigger={
        <Button size="sm" variant="ghost" className="-ml-3">
          {t('setup.ownServer')}
        </Button>
      }
      contentClassName="pt-2"
    >
      <Field label={t('core.baseUrl')}>
        <Input name="baseUrl" type="url" defaultValue={site} />
      </Field>
    </Collapsible>
  );
}

function needsCustomSite(id: string, method: ConnectMethod) {
  return (
    ['github', 'gitlab'].includes(id) &&
    method.type !== 'cli' &&
    !method.fields?.some((field) => field.name === 'baseUrl')
  );
}

/** The value is in the Core. What stands here says so, and lets the person take it back. */
function TakenField({ label, onForget }: { label: string; onForget: () => void }) {
  const { t } = useTranslation('integrations');
  return (
    <div role="status" className="flex min-h-11 items-center gap-2.5 rounded-xl bg-control px-3.5">
      <Lock aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1 text-base">{t('setup.taken', { field: label })}</span>
      <Button size="sm" variant="ghost" onClick={onForget}>
        {t('setup.change')}
      </Button>
    </div>
  );
}

export function ConnectionFields(props: FieldsProps) {
  const { method, integration, previous, taken, onForget, onOpen, takes } = props;
  const { t } = useTranslation('integrations');
  const guide = httpsLink(method.guideUrl);
  const fields = method.fields ?? [];
  return (
    <div className="flex flex-col gap-4 pt-2 empty:hidden">
      {method.setup && (method.type === 'byo-oauth' || method.type === 'device') ? (
        <p className="text-sm text-fg-muted">
          {t('setup.ownApp', { name: atGoogle.has(integration.id) ? 'Google' : integration.name })}
        </p>
      ) : null}
      {method.setup ? <SetupSteps steps={method.setup} onOpen={onOpen} /> : null}
      {method.detected ? <p>{method.detected}</p> : null}
      {/* The steps name the scopes where the person has to pick them. */}
      {method.scopes?.length && !method.setup ? (
        <p className="text-sm text-fg-muted">{method.scopes.join(', ')}</p>
      ) : null}
      {fields
        .filter((field) => !(field.name === 'region' && integration.regions?.length))
        .map((field) =>
          field.name === taken ? (
            <TakenField
              key={field.name}
              label={translateMessage(fieldLabel(field, integration.id))}
              onForget={onForget}
            />
          ) : (
            <CredentialField
              key={field.name}
              field={field}
              id={integration.id}
              previous={previous}
            />
          ),
        )}
      {takes && !taken ? <p className="text-sm text-fg-muted">{t('setup.takes')}</p> : null}
      {needsCustomSite(integration.id, method) ? <OwnServer site={previous?.site} /> : null}
      <Region integration={integration} method={method} previous={previous} />
      {integration.id === 'github' && method.type === 'device' ? <GithubNotice ahead /> : null}
      {guide ? (
        <Link href={guide.href} external variant="muted" className="self-start text-sm">
          {t('core.guide')}
        </Link>
      ) : null}
    </div>
  );
}
