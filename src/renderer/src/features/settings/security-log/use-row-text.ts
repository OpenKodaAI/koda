import { useTranslation } from 'react-i18next';
import { useHostName } from '@/features/hosts';
import { useQuery } from '@/services';
import { useAgentRows } from '../lib/use-agent-rows';
import type { SecurityRow } from './security-csv';

/** Facts of a payload that a person can read as they are. Everything else stays in the file. */
const PLAIN = ['label', 'path', 'host', 'toolName', 'runtime', 'argv0', 'targetOrigin', 'source'];

/** Who did it, and to what, in words: names where the Core still has them, never a bare id. */
export function useRowText() {
  const { t, i18n } = useTranslation('settings');
  const agents = useAgentRows() ?? [];
  const hostName = useHostName();
  const devices = useQuery('remote.devices.list', {});
  const deviceName = (id: string) =>
    devices.data?.find((device) => device.id === id)?.name ?? t('securityLog.unknownDevice');

  const who = (principal: SecurityRow['principal']): string => {
    const [kind = '', ...rest] = principal.split(':');
    const id = rest.join(':');
    if (kind === 'device') return deviceName(id);
    if (kind === 'agent')
      return agents.find((agent) => agent.id === id)?.view.name ?? t('safety.unknownAgent');
    if (kind === 'host') return hostName(id);
    return t(`securityLog.who.${kind}`);
  };

  return ({ name, principal, payload }: SecurityRow) => {
    const title = `securityLog.event.${name}`;
    const text = (key: string) => {
      const value = payload[key];
      return typeof value === 'string' && value !== '' ? value : undefined;
    };
    const host = text('hostId');
    const device = text('deviceId');
    return {
      title: i18n.exists(title, { ns: 'settings' }) ? t(title) : name,
      facts: [
        who(principal),
        ...PLAIN.map(text),
        host && hostName(host),
        device && deviceName(device),
      ].filter((fact): fact is string => Boolean(fact)),
    };
  };
}
