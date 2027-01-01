import { useRef, useState } from 'react';
import {
  getDataLayer,
  readAfter,
  runCommand,
  submitHostSecrets,
  useCommand,
  type HostDetailView,
  type SecretFormId,
} from '@/services';
import { blankDraft, draftErrors, draftOf, secretsOf, toPatch, type HostDraft } from '../lib/draft';
import { addEdits, elsewhere, patchOf, type HostEdits } from '../lib/edits';

/**
 * The draft of a host with its test and its save. The secrets go to the Core once: a test only
 * looks at their form, so the save after it can use the same one.
 *
 * `host` is the newest row. The form shows it with the fields that this person changed over it, and
 * a save sends those only (R5447).
 */
export function useHostForm(host: HostDetailView | undefined) {
  const [start] = useState<HostDraft>(() => (host ? draftOf(host) : blankDraft));
  const [edits, setEdits] = useState<HostEdits>({});
  const stored = host ? draftOf(host) : start;
  const draft: HostDraft = { ...stored, ...edits };
  /** The host changed between what was on the screen and the save, which then waits. */
  const [moved, setMoved] = useState(false);
  const [unread, setUnread] = useState(false);
  const [reading, setReading] = useState(false);
  const [checked, setChecked] = useState(false);
  const [secretFailed, setSecretFailed] = useState(false);
  const form = useRef<{ of: string; id: SecretFormId }>(undefined);
  const create = useCommand('hosts.create');
  const update = useCommand('hosts.update');
  const test = useCommand('hosts.test');
  const [result, setResult] = useState<Awaited<ReturnType<typeof test.run>>>();
  const errors = draftErrors(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(stored);

  const change = (patch: Partial<HostDraft>) => {
    setEdits((now) => addEdits({ ...stored, ...now }, now, patch));
    setMoved(false);
    setResult(undefined);
  };
  /** Opens the secure form again only when a secret was typed since the last one. */
  const secretForm = async (): Promise<SecretFormId | undefined> => {
    const secrets = secretsOf(draft);
    const of = JSON.stringify(secrets);
    if (form.current?.of === of) return form.current.id;
    const id = await submitHostSecrets(secrets, host?.id);
    form.current = id ? { of, id } : undefined;
    return id;
  };
  const withSecrets = async <T>(work: (id: SecretFormId | undefined) => Promise<T>) => {
    setChecked(true);
    setSecretFailed(false);
    if (errors.length > 0) return undefined;
    let id: SecretFormId | undefined;
    try {
      id = await secretForm();
    } catch {
      setSecretFailed(true);
      return undefined;
    }
    const value = await work(id);
    // A form that a refused command took is gone, so the next try opens a new one.
    if (value === undefined) form.current = undefined;
    return value;
  };
  const save = async () => {
    if (!host) return withSecrets((id) => create.run({ host: toPatch(draft, id) }));
    if (reading) return undefined;
    const hostId = host.id as `hst_${string}`;
    setMoved(false);
    setUnread(false);
    let newest = host;
    // Without a connection a read would wait for ever, and the save itself says what is wrong.
    if (getDataLayer().connection.isReady())
      try {
        setReading(true);
        newest = await readAfter('hosts.get', { id: hostId }, 'hosts.update');
      } catch {
        setUnread(true);
        return undefined;
      } finally {
        setReading(false);
      }
    // Nobody has seen this yet. The form shows it now, and the next save is the answer to it.
    if (JSON.stringify(draftOf(newest)) !== JSON.stringify(stored)) {
      setMoved(true);
      return undefined;
    }
    return withSecrets(async (id) => {
      const patch = patchOf(start, edits, newest, id);
      return Object.keys(patch).length > 0 ? update.run({ id: hostId, patch }) : newest;
    });
  };
  const runTest = async () => {
    setResult(undefined);
    if (host) setResult(await test.run({ target: { id: host.id as `hst_${string}` } }));
    else setResult(await withSecrets((id) => test.run({ target: { draft: toPatch(draft, id) } })));
  };
  /** Closing the dialog forgets a form that no host claimed. */
  const discard = () => {
    const id = form.current?.id;
    form.current = undefined;
    if (id) void runCommand('secrets.cancelRequested', { requestId: id }).catch(() => undefined);
  };
  return {
    draft,
    change,
    dirty,
    errors: checked ? errors : [],
    result,
    save,
    runTest,
    discard,
    testing: test.state === 'pending',
    saving: reading || create.state === 'pending' || update.state === 'pending',
    error: create.error ?? update.error ?? test.error,
    secretFailed,
    unread,
    moved,
    elsewhere: elsewhere(start, edits, stored),
  };
}
