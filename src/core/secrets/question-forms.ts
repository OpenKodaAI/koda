import { SECURE_FORM_TTL_MS, type SecureFormField } from '@koda/contracts/entities/vault';
import type { ChangeFeed, Db } from '../db';
import type { Clock, IdGenerator } from '../kernel';
import { vaultTopic, type Emitter } from './emit';
import type { OneUseForms } from './one-use-forms';
import type { QuestionForms } from './ports';

/** Forms whose answer passes through memory only (L03 §5.4 "Questions", R4630). */
export function createQuestionForms(deps: {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  emit: Emitter;
  once: OneUseForms;
}): QuestionForms {
  const { db, clock, once } = deps;

  return {
    ask({ clientId, target, purposeKey, fields }) {
      const id = deps.ids.next('sfm');
      const now = clock.now();
      const expiresAt = now + SECURE_FORM_TTL_MS;
      const stored: SecureFormField[] = fields.map(({ name, label, echo }) => ({
        name,
        label,
        kind: echo ? 'text' : 'secret',
        required: false,
        secretKind: 'generic',
      }));
      let take: (answers: Record<string, string> | undefined) => void = () => undefined;
      const answer = new Promise<Record<string, string> | undefined>((resolve) => {
        take = resolve;
      });
      db.write((tx) => {
        // The marker survives a restart, so a lost question can never become a vault write.
        tx.conn
          .prepare(
            `insert into secure_forms (id, origin, purpose_key, fields, claimed_by, expires_at,
               created_at, ui_client_id, ui_target_kind, ui_target_id)
             values (?, 'ui', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            purposeKey,
            JSON.stringify(stored),
            once.marker,
            expiresAt,
            now,
            clientId,
            target.kind,
            target.id ?? null,
          );
        once.question(tx, id, clientId, take);
        deps.emit.emit(tx, 'secure_form.requested', 'system', {
          formId: id,
          origin: 'ui',
          purposeKey,
        });
      });
      return {
        id,
        expiresAt,
        answer,
        withdraw() {
          db.write((tx) => {
            const { changes } = tx.conn
              .prepare(
                "update secure_forms set state = 'cancelled', answered_at = ? where id = ? and state = 'pending'",
              )
              .run(clock.now(), id);
            if (changes > 0) deps.feed.append(tx, [vaultTopic()]);
            tx.afterCommit(() => once.changed(id));
          });
        },
      };
    },
  };
}
