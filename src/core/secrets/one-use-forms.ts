import type { Id } from '@koda/contracts/ids';
import type { SecureFormField } from '@koda/contracts/entities/vault';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { FormRow } from './form-rows';
import type { AgentFormRequest } from './ports';

const marker = 'invocation';
const missing = () => new KodaError('secure_form.not_found');

interface Pending {
  matches(row: FormRow): boolean;
  /** Refuses the answer before anything is written. */
  check(values: ReadonlyMap<SecureFormField, string>): void;
  accept(values: ReadonlyMap<SecureFormField, string>): void;
  /** The form is over. After an answer this says nothing new. */
  gone?(): void;
}

function onlyAnswer(values: ReadonlyMap<SecureFormField, string>): string {
  const [answer] = values.values();
  if (!answer || values.size !== 1) throw missing();
  if (answer.trimStart().startsWith('secret://'))
    throw new KodaError('tool.secret_ref_not_accepted');
  return answer;
}

type Taker = (answers: Record<string, string> | undefined) => void;

export function oneUseForms() {
  const pending = new Map<string, Pending>();

  function issue(
    tx: WriteTx,
    id: Id<'sfm'>,
    request: AgentFormRequest,
    field: SecureFormField,
    expires: number,
    check: () => void,
  ) {
    const { agentId, runId, conversationId, origin } = request;
    const fields = JSON.stringify([field]);
    const origins = JSON.stringify([origin]);
    let value: string | undefined;
    const claim: Pending = {
      matches: (row) =>
        row.origin === 'agent' &&
        row.claimed_by === marker &&
        row.run_id === runId &&
        row.agent_id === agentId &&
        row.conversation_id === conversationId &&
        row.fields === fields &&
        row.target_origins === origins &&
        row.expires_at === expires &&
        row.result_refs === null,
      check(values) {
        onlyAnswer(values);
        check();
      },
      accept(values) {
        value = onlyAnswer(values);
      },
    };
    tx.afterCommit(() => pending.set(id, claim));
    return () => {
      const answer = value;
      value = undefined;
      pending.delete(id);
      return answer;
    };
  }

  /** A form of the interface whose answer goes to `take`, and to no table. */
  function question(tx: WriteTx, id: Id<'sfm'>, clientId: string, take: Taker) {
    const claim: Pending = {
      matches: (row) =>
        row.origin === 'ui' && row.claimed_by === marker && row.ui_client_id === clientId,
      check: () => undefined,
      accept: (values) =>
        take(Object.fromEntries([...values].map(([{ name }, answer]) => [name, answer]))),
      gone: () => take(undefined),
    };
    tx.afterCommit(() => pending.set(id, claim));
  }

  function submission(row: FormRow, values: Map<SecureFormField, string>) {
    const claim = pending.get(row.id);
    if (!claim && row.claimed_by !== marker) return;
    if (!claim?.matches(row)) throw missing();
    claim.check(values);
    return (tx: WriteTx) => tx.afterCommit(() => claim.accept(values));
  }

  return {
    marker,
    issue,
    question,
    submission,
    changed(id: string) {
      const claim = pending.get(id);
      pending.delete(id);
      claim?.gone?.();
    },
    close() {
      const open = [...pending.values()];
      pending.clear();
      for (const claim of open) claim.gone?.();
    },
  };
}
export type OneUseForms = ReturnType<typeof oneUseForms>;
