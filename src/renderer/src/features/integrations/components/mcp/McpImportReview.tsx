import type { Dispatch, SetStateAction } from 'react';
import type { MessageRef } from '@/domain';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Field, Input, Spinner } from '@/design-system/primitives';
import {
  useCommand,
  useDataLayer,
  useConnection,
  errorCode,
  type OutputOf,
  type InputOf,
} from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

type Entry = OutputOf<'mcp.scanImports'>[number];
type Decision = InputOf<'mcp.applyImport'>['candidates'][number];
interface Props {
  entry: Entry;
  choice: Decision;
  update: (change: Partial<Decision>) => void;
}

function Arguments({ entry, choice, update }: Props) {
  const { t } = useTranslation('integrations');
  const secret = choice.secretArgs ?? [];
  return (
    <>
      {' '}
      {entry.args.length > 0 && <p>{t('mcpManage.mark')}</p>}
      {entry.args.map((arg, index) => (
        <Checkbox
          key={index}
          label={secret.includes(index) ? '•••' : arg}
          checked={arg === '•••' || secret.includes(index)}
          disabled={!choice.include || arg === '•••'}
          onCheckedChange={(checked) =>
            update({ secretArgs: checked ? [...secret, index] : secret.filter((i) => i !== index) })
          }
        />
      ))}
    </>
  );
}
function Candidate({ entry, choice, update }: Props) {
  const { t } = useTranslation('integrations');

  return (
    <section className="flex flex-col gap-2 py-3 wrap-anywhere">
      <Checkbox
        label={entry.name}
        checked={choice.include}
        disabled={!!entry.error || entry.flags.includes('duplicate')}
        onCheckedChange={(checked) => update({ include: checked === true })}
      />
      <p className="text-xs text-fg-muted">
        {entry.source} · {t('mcpManage.' + entry.scope.kind)}{' '}
        {entry.scope.kind !== 'workspace' && entry.scope.id}
      </p>
      <code className="whitespace-pre-wrap">{entry.endpoint}</code>
      {entry.envKeys.length > 0 && (
        <p>
          {t('mcpDialog.env')} · {entry.envKeys.join(', ')}
        </p>
      )}
      {entry.flags.map((flag) => (
        <p key={flag} className="text-warning">
          {t('mcpManage.flag-' + flag)}
        </p>
      ))}
      {entry.error && <p role="alert">{translateMessage(entry.error)}</p>}
      <Arguments entry={entry} choice={choice} update={update} />
      {choice.include && (
        <>
          {entry.flags.includes('unpinned') && (
            <Field label={t('mcpManage.version')}>
              <Input
                value={choice.pinVersion ?? ''}
                onChange={(e) => update({ pinVersion: e.target.value.trim() })}
              />
            </Field>
          )}
          <Checkbox
            label={t('mcpManage.importSecrets')}
            checked={choice.importSecrets}
            onCheckedChange={(checked) => update({ importSecrets: checked === true })}
          />
        </>
      )}
    </section>
  );
}
function invalidSelection(pending: boolean, count: number, blocked: boolean, state: string) {
  return pending || count < 1 || count > 100 || blocked || state !== 'ready';
}
interface ReviewProps {
  /** Its own button was the question: look at once, without a title. */
  auto?: boolean;
}
export function McpImportReview({ auto = false }: ReviewProps) {
  const { t } = useTranslation('integrations');
  const layer = useDataLayer();
  const { state, capabilities } = useConnection();
  const apply = useCommand('mcp.applyImport');
  const [entries, setEntries] = useState<Entry[]>();
  const [choices, setChoices] = useState<Decision[]>([]);
  const [result, setResult] = useState<OutputOf<'mcp.applyImport'>['value']>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const selected = choices.filter((row) => row.include);
  const blocked = entries?.some(
    (row, i) => row.flags.includes('unpinned') && choices[i]?.include && !choices[i]?.pinVersion,
  );
  async function scan() {
    setBusy(true);
    setEntries(undefined);
    setResult(undefined);
    setIssue('');
    try {
      const rows = (await layer.readAfterWrites(
        'mcp.scanImports',
        {},
        'mcp.applyImport',
      )) as Entry[];
      setChoices(rows.map(({ id }) => ({ id, include: false, importSecrets: false })));
      setEntries(rows);
    } catch (error) {
      const key = errorCode(error);
      setIssue(key ? translateMessage({ key }) : t('mcpManage.failed'));
    } finally {
      setBusy(false);
    }
  }
  const asked = useRef(!auto);
  useEffect(() => {
    if (asked.current || state !== 'ready') return;
    asked.current = true;
    void scan();
  });
  async function save() {
    const servers = await apply.run({ candidates: selected });
    if (servers) {
      setEntries(undefined);
      setResult(servers);
    }
  }
  if (capabilities && !capabilities.has('mcp.scanImports')) return <p>{t('common:coming_soon')}</p>;
  const pending = apply.state === 'pending';
  const disabled = invalidSelection(pending, selected.length, !!blocked, state);
  return (
    <section className="flex flex-col gap-3 text-sm">
      {auto ? null : (
        <>
          <h3 className="font-medium">{t('mcpManage.import')}</h3>
          <p>{t('mcpManage.hint')}</p>
        </>
      )}
      {state !== 'ready' && <p>{t('mcpManage.offline')}</p>}
      {auto ? (
        busy && <Spinner />
      ) : (
        <Button
          className="self-start"
          loading={busy}
          disabled={pending || state !== 'ready'}
          onClick={() => void scan()}
        >
          {t('mcpManage.scan')}
        </Button>
      )}
      {issue && <p role="alert">{issue}</p>}
      {entries?.length === 0 && <p>{t('mcpManage.noItems')}</p>}
      {entries && (
        <Selections
          entries={entries}
          choices={choices}
          setChoices={setChoices}
          selected={selected.length}
          pending={pending}
          disabled={disabled}
          save={save}
          error={apply.error?.messageRef}
        />
      )}
      {result?.map((server) => (
        <p key={server.id}>
          {server.name} · {server.enabled ? t('mcpManage.enabled') : t('mcpManage.disabled')}
        </p>
      ))}
    </section>
  );
}

interface SelectionProps {
  entries: Entry[];
  choices: Decision[];
  setChoices: Dispatch<SetStateAction<Decision[]>>;
  selected: number;
  pending: boolean;
  disabled: boolean;
  save: () => Promise<void>;
  error?: MessageRef;
}
function Selections({
  entries,
  choices,
  setChoices,
  selected,
  pending,
  disabled,
  save,
  error,
}: SelectionProps) {
  const { t } = useTranslation('integrations');
  return (
    <>
      {' '}
      {entries.length > 0 && (
        <fieldset className="divide-y divide-line" disabled={pending}>
          {entries.map((entry, index) => {
            const choice = choices[index];
            return (
              choice && (
                <Candidate
                  key={entry.id}
                  entry={entry}
                  choice={choice}
                  update={(change) =>
                    setChoices((rows) =>
                      rows.map((r, i) => (i === index ? { ...r, ...change } : r)),
                    )
                  }
                />
              )
            );
          })}
          {selected > 100 && <p>{t('mcpManage.selectLimit')}</p>}
          {error && <p role="alert">{translateMessage(error)}</p>}
          <Button
            variant="primary"
            loading={pending}
            disabled={disabled}
            onClick={() => void save()}
          >
            {t('mcpManage.apply')}
          </Button>
        </fieldset>
      )}
    </>
  );
}
