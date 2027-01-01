import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Dialog, Input } from '@/design-system/primitives';
import { runCommand, useDataLayer, type DataLayer, type OutputOf } from '@/services';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { readAllPages } from '../lib/read-all-pages';

type Page = OutputOf<'agents.list'>;
type Person = Pick<Page['items'][number], 'name' | 'id' | 'state'>;
interface Result {
  succeeded: number;
  failed: Person[];
  removed: number;
}
type Names = ReadonlyMap<string, string>;
async function targets(layer: DataLayer) {
  const fetch = (state: 'active' | 'archived') =>
    readAllPages<Person>(
      (cursor) =>
        layer.readAfterWrites('agents.list', { state, cursor }, 'memory.clear') as Promise<Page>,
    );
  const pages = await Promise.all([fetch('active'), fetch('archived')]);
  return [
    ...new Map(pages.flat().map(({ id, name, state }) => [id, { id, name, state }])).values(),
  ];
}

async function submit(targets: Person[], names: Names, previous?: Result) {
  const result: Result = {
    succeeded: previous?.succeeded ?? 0,
    failed: [],
    removed: previous?.removed ?? 0,
  };
  for (const agent of targets) {
    const confirmName = names.get(agent.id);
    if (confirmName !== agent.name) {
      result.failed.push(agent);
      continue;
    }
    try {
      const { deleted } = await runCommand('memory.clear', { agentId: agent.id, confirmName });
      result.succeeded++;
      result.removed += deleted;
    } catch {
      result.failed.push(agent);
    }
  }
  return result;
}

function ConfirmName({
  agent,
  names,
  update,
}: {
  agent: Person;
  names: Names;
  update: (next: Names) => void;
}) {
  const { t } = useTranslation('settings');
  const { id, name, state } = agent;
  function change(value?: string) {
    const next = new Map(names);
    if (value === undefined) next.delete(id);
    else next.set(id, value);
    update(next);
  }
  return (
    <li className="flex flex-col gap-2 py-2">
      <Checkbox
        label={name}
        checked={names.has(id)}
        onCheckedChange={(checked) => change(checked === true ? '' : undefined)}
        description={state === 'archived' ? t('clear.archived') : undefined}
      />
      {names.has(id) && (
        <label className="flex flex-col gap-1 text-xs text-fg-secondary">
          {t('clear.confirmName', { name })}
          <Input
            value={names.get(id)}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => change(e.target.value)}
          />
        </label>
      )}
    </li>
  );
}
function Selection({
  rows,
  names,
  update,
}: {
  rows: Person[];
  names: Names;
  update: (next: Names) => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <>
      <Checkbox
        label={t('clear.all')}
        checked={names.size === rows.length ? true : names.size ? 'indeterminate' : false}
        onCheckedChange={(checked) =>
          update(
            checked === true
              ? new Map(rows.map((row) => [row.id, names.get(row.id) ?? '']))
              : new Map(),
          )
        }
      />
      <ul className="divide-y divide-line">
        {rows.map((agent) => (
          <ConfirmName key={agent.id} agent={agent} names={names} update={update} />
        ))}
      </ul>
    </>
  );
}
function Outcome({ result }: { result: Result }) {
  const { t } = useTranslation('settings');
  return (
    <div role="status" className="flex flex-col gap-2 text-sm text-fg-secondary">
      <p>
        {t('clear.result', {
          succeeded: result.succeeded,
          failed: result.failed.length,
          count: result.removed,
        })}
      </p>
      {result.failed.length > 0 && (
        <>
          <p>{t('clear.onlyFailed')}</p>
          <ul>
            {result.failed.map((row) => (
              <li key={row.id}>{row.name}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
function useReset() {
  const layer = useDataLayer();
  const [rows, setRows] = useState<Person[] | null>();
  const [attempt, retry] = useState(0);
  const [names, update] = useState<Names>(new Map());
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    void targets(layer).then(
      (list) => {
        if (live) setRows(list);
      },
      () => {
        if (live) setRows(null);
      },
    );
    return () => {
      live = false;
    };
  }, [layer, attempt]);
  const selected = result?.failed ?? rows?.filter((row) => names.has(row.id)) ?? [];
  const valid = selected.length > 0 && selected.every((row) => names.get(row.id) === row.name);
  async function clear() {
    if (!valid || pending.current) return;
    pending.current = true;
    setBusy(true);
    setResult(await submit(selected, names, result));
    pending.current = false;
    setBusy(false);
  }
  return {
    rows,
    names,
    update,
    result,
    busy,
    valid,
    clear,
    reload: () => {
      setRows(undefined);
      retry((a) => a + 1);
    },
    showSubmit: Boolean(rows?.length && (!result || selected.length)),
  };
}
function Choices({ state }: { state: ReturnType<typeof useReset> }) {
  const { t } = useTranslation('settings');
  const { rows, result, names, update, reload } = state;
  if (result) return <Outcome result={result} />;
  if (rows === undefined) return <p role="status">{t('query.loading')}</p>;
  if (!rows)
    return (
      <div role="alert">
        {t('query.error')} <Button onClick={reload}>{t('query.retry')}</Button>
      </div>
    );
  if (!rows.length) return <p>{t('clear.empty')}</p>;
  return <Selection rows={rows} names={names} update={update} />;
}
function ResetDialog({ close }: { close: () => void }) {
  const { t } = useTranslation('settings');
  const state = useReset();
  const { busy, valid, result, clear, showSubmit } = state;
  return (
    <Dialog
      open
      hideClose
      title={t('rows.clearMemory.label')}
      description={t('clear.warning')}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t(result ? 'clear.close' : 'clear.cancel')}
          </Button>
          {showSubmit ? (
            <Button variant="danger" disabled={!valid} loading={busy} onClick={() => void clear()}>
              {t(result ? 'clear.retry' : 'clear.submit')}
            </Button>
          ) : null}
        </>
      }
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <Choices state={state} />
      </fieldset>
    </Dialog>
  );
}
export function AgentMemoryClear() {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  const trigger = useDialogTrigger(open);
  return (
    <>
      <Button ref={trigger} variant="danger" onClick={() => setOpen(true)}>
        {t('actions.clearMemory')}
      </Button>
      {open && <ResetDialog close={() => setOpen(false)} />}
    </>
  );
}
