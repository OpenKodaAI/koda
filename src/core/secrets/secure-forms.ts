import {
  AllowedOriginsSchema,
  SECURE_FORM_TTL_MS,
  type SecretRef,
  type SecureFormField,
} from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { KodaError } from '../kernel';
import { hintFor } from './crypto';
import { distinctEntries, ownerTopic, vaultTopic } from './emit';
import { formAccess, checkFormClient } from './form-access';
import { createFormClaims } from './form-claims';
import { oneUseForms } from './one-use-forms';
import { expireInTx, fieldsOf, formPayload, isDue, valuesFor, type FormRow } from './form-rows';
import { REVEALABLE_KINDS, refOf } from './secret-rows';
import type { StoreDeps } from './secret-store';

/**
 * The Secure Form (L03 §4.2, §5.4): `ui` forms, and the submit of agent forms (`agent-forms.ts`). A form is created by
 * an owner screen, answered once (`UPDATE … WHERE state = 'pending'`: first answer wins), and its
 * refs stay unowned until the owner command claims them. Unclaimed refs are deleted at expiry.
 */

/** The owner an agent form's value is bound to at submit (§5.4 step 4), or `null` for `ui`. */
function agentBinding(form: FormRow): { agentId: string; origins: string } | null {
  if (form.origin !== 'agent') return null;
  const agentId = form.agent_id ?? null;
  const origins = AllowedOriginsSchema.safeParse(JSON.parse(form.target_origins ?? 'null'));
  if (agentId === null || !origins.success || origins.data.length === 0) {
    throw new KodaError('core.internal', { detail: 'agent form without its binding' });
  }
  return { agentId, origins: JSON.stringify(origins.data) };
}

export function createSecureForms(deps: StoreDeps) {
  const { db, feed, clock, emit, cipher, redactor } = deps;
  const once = oneUseForms();
  const listeners = new Set<(formId: string) => void>();
  const changed = (tx: { afterCommit(fn: () => void): void }, formId: string) =>
    tx.afterCommit(() => {
      once.changed(formId);
      for (const listener of [...listeners]) listener(formId);
    });
  const byId = db.conn.prepare('select * from secure_forms where id = ?');
  const get = (id: string) => byId.get(id) as FormRow | undefined;
  /** Loads a form, expiring it first when its time has passed. */
  function load(id: string): FormRow {
    const row = get(id);
    if (!row) throw new KodaError('secure_form.not_found');
    if (!isDue(row, clock.now())) return row;
    db.write((tx) => {
      const entries = expireInTx(tx, row, redactor);
      if (entries.length > 0) feed.append(tx, entries);
      changed(tx, row.id);
    });
    throw new KodaError('secure_form.expired');
  }

  function create(
    input: KodaInputs['secrets']['createForm'],
    principal: Principal,
    clientId = 'in-process',
  ): KodaOutputs['secrets']['createForm'] {
    const id = deps.ids.next('sfm');
    const now = clock.now();
    db.write((tx) => {
      tx.conn
        .prepare(
          `insert into secure_forms (id,origin,purpose_key,fields,expires_at,created_at,ui_client_id,ui_target_kind,ui_target_id)
           values (?, 'ui', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.purposeKey,
          JSON.stringify(input.fields),
          now + SECURE_FORM_TTL_MS,
          now,
          clientId,
          input.target.kind,
          input.target.id ?? null,
        );
      emit.emit(tx, 'secure_form.requested', principal, {
        formId: id,
        origin: 'ui',
        purposeKey: input.purposeKey,
      });
    });
    return { value: { requestId: id }, changeSeq: feed.head() };
  }

  function submit(
    input: KodaInputs['secrets']['submitRequested'],
    principal: Principal,
    clientId = 'in-process',
  ): KodaOutputs['secrets']['submitRequested'] {
    if (principal !== 'local-desktop') {
      throw new KodaError('rpc.forbidden', { params: { reason: 'principal' } });
    }
    const form = load(input.requestId);
    checkFormClient(form, clientId);
    if (form.state === 'expired') throw new KodaError('secure_form.expired');
    if (form.state !== 'pending') throw new KodaError('secure_form.answered');
    const values = valuesFor(fieldsOf(form), input);
    const binding = agentBinding(form);
    const deliver = once.submission(form, values);
    // The answer to a question is written nowhere, so it needs no vault.
    if (!deliver || form.origin === 'agent') deps.vault.requireUnlocked();
    const now = clock.now();
    const refs: Record<string, SecretRef> = {};
    const created: { id: string; field: SecureFormField; value: string }[] = [];
    const changeSeq = db.write((tx) => {
      const won = tx.conn
        .prepare(
          "update secure_forms set state = 'submitted', answered_at = ? where id = ? and state = 'pending'",
        )
        .run(now, form.id).changes;
      if (won === 0) throw new KodaError('secure_form.answered');
      if (deliver) {
        deliver(tx);
        emit.emit(tx, 'secure_form.submitted', principal, formPayload(form));
        changed(tx, form.id);
        return feed.append(tx, [vaultTopic()]);
      }
      // An agent form's value is owned by the requesting agent and bound to the form's origins
      // from its first write (§5.4 step 4): no unowned window, nothing outside L03 binds it.
      const insert = tx.conn.prepare(
        `insert into secrets (id, kind, label, hint, key_id, nonce, ciphertext, revealable,
           owner_kind, owner_id, requested_by_agent, allowed_origins, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const [field, value] of values) {
        const id = deps.ids.next('sec');
        const sealed = cipher.seal(id, field.secretKind, value);
        const revealable = REVEALABLE_KINDS.has(field.secretKind) ? 1 : 0;
        const hint = hintFor(field.secretKind, value);
        insert.run(
          id,
          field.secretKind,
          field.label,
          hint,
          sealed.keyId,
          sealed.nonce,
          sealed.ciphertext,
          revealable,
          binding ? 'agent' : null,
          binding?.agentId ?? null,
          binding?.agentId ?? null,
          binding?.origins ?? null,
          now,
          now,
        );
        refs[field.name] = refOf(id);
        created.push({ id, field, value });
        emit.emit(
          tx,
          'secret.created',
          principal,
          {
            secretId: id,
            kind: field.secretKind,
            label: field.label,
            ownerKind: binding ? 'agent' : null,
            ownerId: binding?.agentId ?? null,
          },
          { kind: 'secret', id },
        );
      }
      tx.conn
        .prepare('update secure_forms set result_refs = ?, claimed_by = ? where id = ?')
        .run(JSON.stringify(refs), binding ? `agent:${binding.agentId}` : null, form.id);
      emit.emit(tx, 'secure_form.submitted', principal, formPayload(form));
      changed(tx, form.id);
      const owner = binding ? [ownerTopic('agent', binding.agentId)] : [];
      return feed.append(
        tx,
        distinctEntries([vaultTopic(), ...owner, ...created.map((c) => vaultTopic(c.id))]),
      );
    });
    for (const c of created) redactor.addSecret(c.id, c.field.label, c.field.secretKind, c.value);
    return { value: { ok: true, refs }, changeSeq };
  }

  function cancel(
    input: KodaInputs['secrets']['cancelRequested'],
    principal: Principal,
    clientId = 'in-process',
  ): KodaOutputs['secrets']['cancelRequested'] {
    let form: FormRow;
    try {
      form = load(input.requestId);
      checkFormClient(form, clientId);
    } catch (error) {
      if (error instanceof KodaError && error.code === 'secure_form.expired') {
        throw new KodaError('secure_form.answered');
      }
      throw error;
    }
    const changeSeq = db.write((tx) => {
      const won = tx.conn
        .prepare(
          "update secure_forms set state = 'cancelled', answered_at = ? where id = ? and state = 'pending'",
        )
        .run(clock.now(), form.id).changes;
      if (won === 0) throw new KodaError('secure_form.answered');
      emit.emit(tx, 'secure_form.cancelled', principal, formPayload(form));
      changed(tx, form.id);
      return feed.head();
    });
    return { value: { ok: true }, changeSeq };
  }

  /** Expires every due form (the 30 min rule, §4.2). Returns how many changed. */
  function sweep(): number {
    const due = db.conn
      .prepare(
        `select * from secure_forms where expires_at <= ?
           and (state = 'pending' or (state = 'submitted' and claimed_by is null))`,
      )
      .all(clock.now()) as FormRow[];
    if (due.length === 0) return 0;
    db.write((tx) => {
      const entries = due.flatMap((row) => expireInTx(tx, row, redactor));
      if (entries.length > 0) feed.append(tx, entries);
      for (const row of due) changed(tx, row.id);
    });
    return due.length;
  }

  const claims = createFormClaims({ db, feed, clock, emit });
  return {
    create,
    submit,
    cancel,
    authorizeForm: formAccess(get),
    claim: claims.claim,
    bindUnbound: claims.bindUnbound,
    peek: claims.peek,
    sweep,
    changed,
    once,
    /** Form changes after their commit (agent forms wait on them, `agent-forms.ts`). */
    onFormChanged(listener: (formId: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type SecureForms = ReturnType<typeof createSecureForms>;
