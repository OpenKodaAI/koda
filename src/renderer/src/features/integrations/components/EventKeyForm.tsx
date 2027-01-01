import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';
import { toKodaError, type AccountView } from '@/services/integrations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { refreshIntegrations } from '../lib/commands';
import { saveEventKey } from '../lib/connection';
import { jiraSite } from '../lib/jira';

interface Props {
  /** Id of the integration. */
  id: string;
  account: AccountView;
  guide?: URL;
}

/** The separate API credential that brings events and task sync (L16 §5.13). */
export function EventKeyForm({ id, account, guide }: Props) {
  const { t } = useTranslation('integrations');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const jira = id === 'jira';
  const save = async (form: HTMLFormElement | null) => {
    const site = form?.elements.namedItem('site');
    if (site instanceof HTMLInputElement && !jiraSite(site.value)) {
      setError(t('credentials.siteInvalid'));
      site.focus();
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      await saveEventKey(id, account.id, form);
      refreshIntegrations(id);
    } catch (caught) {
      setError(translateMessage(toKodaError(caught).messageRef));
    } finally {
      setPending(false);
    }
  };
  return (
    <details
      onToggle={(event) => {
        if (!event.currentTarget.open) event.currentTarget.querySelector('form')?.reset();
      }}
    >
      <summary className="cursor-pointer">{t('core.events')}</summary>
      <form
        className="flex flex-col gap-2 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save(event.currentTarget);
        }}
      >
        {jira ? (
          <>
            <Field label={t('credentials.site')} hint={t('credentials.siteHint')}>
              <Input name="site" required placeholder="acme.atlassian.net" spellCheck={false} />
            </Field>
            <Field label={t('credentials.email')} hint={t('credentials.jiraEmailHint')}>
              <Input name="email" type="email" required autoComplete="off" />
            </Field>
          </>
        ) : null}
        <Field label={t(jira ? 'credentials.jiraToken' : 'core.events')}>
          <Input type="password" name="token" required autoComplete="off" spellCheck={false} />
        </Field>
        {account.apiScopes.length ? <p>{account.apiScopes.join(', ')}</p> : null}
        <div className="flex flex-wrap gap-2">
          {guide ? (
            <Button size="sm" asChild>
              <a href={guide.href} target="_blank" rel="noreferrer">
                {t('core.guide')}
              </a>
            </Button>
          ) : null}
          <Button type="submit" size="sm" loading={pending}>
            {t('common:actions.save')}
          </Button>
          {account.apiCredentialSet ? (
            <Button size="sm" disabled={pending} onClick={() => void save(null)}>
              {t('core.clear')}
            </Button>
          ) : null}
        </div>
        {error ? <p role="alert">{error}</p> : null}
      </form>
    </details>
  );
}
