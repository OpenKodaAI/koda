import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Dialog, RadioGroup } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import type { OutputOf, InputOf } from '@/services';

export type Archive = OutputOf<'storage.inspectImport'>['value'];
export type Selection = InputOf<'storage.importAgents'>;
type Includes = NonNullable<Selection['include']>;
const choices = ['memory', 'knowledgeFiles', 'conversations'] as const;

function Summary({ source }: { source: Archive }) {
  const { t } = useTranslation('settings');
  const dates = useDates();
  const { manifest, warnings } = source;
  const when = dates.dateTime(manifest.createdAt);
  return (
    <div className="flex flex-col gap-1 text-xs text-fg-muted">
      <span>
        {t('archive.summary', {
          date: when,
          version: manifest.appVersion,
          size: formatBytes(manifest.totalBytes),
        })}
      </span>
      {warnings.map(({ key }, index) => (
        <p role="status" key={key + index}>
          {t(
            key === 'storage.import.will_migrate' || key === 'storage.import.older_schema'
              ? 'archive.migrate'
              : 'archive.warning',
          )}
        </p>
      ))}
    </div>
  );
}

interface Props {
  source: Archive;
  pending: boolean;
  close: () => void;
  prepare: (selection: Selection) => Promise<void>;
  replace: () => Promise<void>;
}
type Way = 'add' | 'replace';
export function ArchiveChoiceDialog({ source, pending, close, prepare, replace }: Props) {
  const { t } = useTranslation('settings');
  const [way, setWay] = useState<Way>('add');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [include, setInclude] = useState<Includes>({
    memory: false,
    knowledgeFiles: false,
    conversations: false,
  });
  const chosen = source.agents.filter((agent) => selected.has(agent.id));
  function toggle(id: string, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
  }
  return (
    <Dialog
      open
      title={t('archive.title')}
      description={t(way === 'add' ? 'archive.reviewInfo' : 'archive.replaceInfo')}
      hideClose
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t('common:actions.cancel')}
          </Button>
          {way === 'replace' ? (
            <Button variant="danger" loading={pending} onClick={() => void replace()}>
              {t('archive.replace')}
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={pending}
              disabled={!chosen.length}
              onClick={() =>
                void prepare({
                  archiveId: source.archiveId,
                  agentIds: chosen.map((a) => a.id),
                  include,
                })
              }
            >
              {t('archive.stage')}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Summary source={source} />
        <RadioGroup<Way>
          variant="card"
          aria-label={t('archive.way')}
          value={way}
          disabled={pending}
          onValueChange={setWay}
          options={(['add', 'replace'] as const).map((value) => ({
            value,
            label: t(`archive.ways.${value}`),
            description: t(`archive.waysHint.${value}`),
          }))}
        />
        {way === 'replace' ? (
          <p className="text-sm text-fg-secondary">{t('archive.replaceAfter')}</p>
        ) : !source.agents.length ? (
          <p role="status" className="text-sm text-fg-muted">
            {t('archive.empty')}
          </p>
        ) : (
          <>
            <fieldset className="flex min-w-0 flex-col gap-3" disabled={pending}>
              <legend className="mb-2 text-sm font-medium text-fg">{t('archive.choose')}</legend>
              {source.agents.map(({ id, name, sessions }) => (
                <Checkbox
                  key={id}
                  label={<bdi>{name}</bdi>}
                  checked={selected.has(id)}
                  description={t('archive.sessions', { count: sessions })}
                  onCheckedChange={(value) => toggle(id, value === true)}
                />
              ))}
            </fieldset>
            <fieldset className="flex min-w-0 flex-col gap-3" disabled={pending}>
              <legend className="mb-2 text-sm font-medium text-fg">{t('archive.also')}</legend>
              {choices.map((key) => (
                <Checkbox
                  key={key}
                  label={t(`archive.${key}`)}
                  checked={include[key] === true}
                  onCheckedChange={(value) => setInclude({ ...include, [key]: value === true })}
                />
              ))}
            </fieldset>
            <p className="text-xs text-fg-muted">{t('archive.scope')}</p>
          </>
        )}
      </div>
    </Dialog>
  );
}
