import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Collapsible } from '@/design-system/primitives';
import { CleanupFacts, CopyCommand } from '@/features/hosts';
import {
  useQuery,
  type HostAutonomyStatus,
  type HostDetailView,
  type HostOwedView,
} from '@/services';

/** What starts Koda together with its host (L24b §5.33.5). */

type Boot = NonNullable<HostAutonomyStatus['boot']>;
const STEPS = ['no_manager', 'not_enabled', 'not_ours', 'unsupported'];

function Text({ children }: { children: string }) {
  return (
    <pre className="w-full rounded-md bg-inset px-2 py-1.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-fg-secondary">
      {children}
    </pre>
  );
}

/** Every file and every command, before anything is written. */
function Written({ boot }: { boot: Boot }) {
  const { t } = useTranslation('hosts');
  return (
    <Collapsible
      trigger={(open) => (
        <Button size="sm" variant="ghost">
          {t(open ? 'autonomy.boot.hide' : 'autonomy.boot.show')}
        </Button>
      )}
      contentClassName="flex flex-col gap-3 pt-2"
    >
      {boot.files.map(({ path, text }) => (
        <figure key={path} className="flex flex-col gap-1">
          <figcaption className="text-xs break-all text-fg-muted">{path}</figcaption>
          <Text>{text}</Text>
        </figure>
      ))}
      {boot.commands.length > 0 ? (
        <figure className="flex flex-col gap-1">
          <figcaption className="text-xs text-fg-muted">{t('autonomy.boot.commands')}</figcaption>
          <Text>{boot.commands.join('\n')}</Text>
        </figure>
      ) : null}
    </Collapsible>
  );
}

export interface BootChoiceProps {
  host: HostDetailView;
  checked: boolean;
  onChange: (on: boolean) => void;
}
export function BootChoice({ host, checked, onChange }: BootChoiceProps) {
  const { t } = useTranslation('hosts');
  const { data } = useQuery('hosts.autonomyStatus', { id: host.id as `hst_${string}` });
  return (
    <div className="flex flex-col gap-2">
      <Checkbox
        label={t('autonomy.boot.label')}
        description={t('autonomy.boot.hint', { name: host.name })}
        checked={checked}
        onCheckedChange={(on) => onChange(on === true)}
      />
      {!checked ? null : data?.boot ? (
        <Written boot={data.boot} />
      ) : data ? (
        <p role="note" className="text-xs text-fg-muted">
          {t('autonomy.boot.unknown', { name: host.name })}
        </p>
      ) : null}
    </div>
  );
}

/** Where it stands: a word for the list of facts. */
export function bootText({ bootService, boot }: HostAutonomyStatus) {
  if (bootService === 'installed')
    return boot?.startsAt === 'login' ? ('atLogin' as const) : ('atBoot' as const);
  if (bootService !== 'none') return bootService;
  // It was put there once, and the host did not hear yet that it goes.
  return boot && (boot.startsAt !== null || boot.failedStep !== null)
    ? ('removing' as const)
    : ('none' as const);
}

/** What is left for the person: the step that failed, or what an administrator can do. */
export function BootNotes({
  name,
  status,
  owed,
}: {
  name: string;
  status: HostAutonomyStatus;
  /** What the host has. With it goes the line that takes back an administrator's command. */
  owed?: HostOwedView | undefined;
}) {
  const { t } = useTranslation('hosts');
  const { bootService, boot } = status;
  if (bootService !== 'installed' && bootService !== 'failed') return null;
  const command = boot?.adminCommand;
  const undo = owed?.adminUndo;
  const step = boot?.failedStep ?? '';
  if (bootService !== 'failed' && !command && !undo) return null;
  return (
    <div className="flex w-full flex-col items-start gap-2">
      {bootService === 'failed' ? (
        <p role="status" className="text-xs text-warning">
          {t(`autonomy.boot.step.${STEPS.includes(step) ? step : 'failed'}`, { name })}
        </p>
      ) : null}
      {command ? (
        <>
          <p className="text-xs text-fg-muted">{t('autonomy.boot.admin', { name })}</p>
          <CopyCommand>{command}</CopyCommand>
        </>
      ) : null}
      {owed && undo ? <CleanupFacts owed={{ ...owed, cleanupError: undefined }} /> : null}
    </div>
  );
}
