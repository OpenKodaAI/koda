import { useTranslation } from 'react-i18next';
import type { HostWindowsCaps } from '@/services';

/** What works in another way on a Windows host without the helper program (L24b §5.30). */
function differences(caps: HostWindowsCaps): string[] {
  return [
    ...(caps.detach === 'none' ? ['detachNone'] : caps.detach === 'wmi' ? [] : ['detachOther']),
    ...(caps.treeKill === 'taskkill' ? ['treeKill'] : []),
    ...(caps.atomicWrite === 'replace' ? ['atomicWrite'] : []),
    ...(caps.durableTerminals ? [] : ['terminals']),
    ...(caps.gitCredential === 'env' ? ['gitCredential'] : []),
    ...(caps.cliHelper ? [] : ['cliHelper']),
    ...(caps.crashDumpGuard ? [] : ['crashDump']),
  ];
}

export function WindowsDifferences({ caps }: { caps: HostWindowsCaps }) {
  const { t } = useTranslation('hosts');
  if (caps.driver !== 'powershell') return null;
  const list = differences(caps);
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-fg">{t('windows.title')}</h4>
      <p className="text-xs text-fg-muted">{t('windows.note')}</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-4 text-xs text-fg-secondary">
        {list.map((key) => (
          <li key={key}>{t(`windows.${key}`)}</li>
        ))}
      </ul>
    </section>
  );
}
