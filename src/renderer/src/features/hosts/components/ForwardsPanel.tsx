import { ExternalLink, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Input } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery, type HostView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useHere } from '../hooks/use-hosts';

/**
 * The ports of a host that this computer has open. Each one is reached from this computer only, so
 * a phone shows them without a link and without the form: `127.0.0.1` there is the phone (R5428).
 */
export function ForwardsPanel({ host }: { host: HostView }) {
  const { t } = useTranslation('hosts');
  const here = useHere();
  const phone = useDataLayer().target === 'pwa';
  const hostId = host.id as `hst_${string}`;
  const { data } = useQuery('hosts.forwards.list', { hostId });
  const open = useCommand('hosts.forwards.open');
  const close = useCommand('hosts.forwards.close');
  const [port, setPort] = useState('');
  const valid = /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65_535;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (valid && (await open.run({ hostId, remotePort: Number(port) }))) setPort('');
  };
  const error = open.error ?? close.error;
  const field = `forward-${host.id}`;
  return (
    <section className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-fg">{t('forwards.title')}</h4>
      {data && data.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {data.map((forward) => {
            const from = `${host.name}:${forward.remotePort}`;
            return (
              <li key={forward.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono text-fg">{from}</span>
                <span className="text-fg-muted">
                  {t(`forwards.state.${forward.state}`, {
                    port: forward.localPort,
                    ...here,
                  })}
                </span>
                {forward.state === 'open' && !phone ? (
                  <Button
                    asChild
                    size="xs"
                    variant="ghost"
                    icon={<ExternalLink strokeWidth={1.75} />}
                  >
                    <a href={forward.localUrl} target="_blank" rel="noreferrer">
                      {t('forwards.open')}
                    </a>
                  </Button>
                ) : null}
                <IconButton
                  size="xs"
                  label={t('forwards.close', { name: from })}
                  onClick={() => void close.run({ id: forward.id as `pfw_${string}` })}
                >
                  <X strokeWidth={1.75} />
                </IconButton>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-fg-muted">{t('forwards.empty', here)}</p>
      )}
      {host.status === 'online' && !phone ? (
        <form
          noValidate
          className="flex items-center gap-2"
          onSubmit={(event) => void submit(event)}
        >
          <label htmlFor={field} className="text-xs text-fg-secondary">
            {t('forwards.port')}
          </label>
          <Input
            id={field}
            size="sm"
            inputMode="numeric"
            autoComplete="off"
            value={port}
            containerClassName="w-20"
            onChange={(event) => setPort(event.target.value.trim())}
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!valid}
            loading={open.state === 'pending'}
          >
            {t('forwards.add')}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(error.messageRef)}
        </p>
      ) : null}
    </section>
  );
}
