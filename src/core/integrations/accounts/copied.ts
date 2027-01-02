import { createHash } from 'node:crypto';
import { copiedFields, type ConnectField } from '@koda/contracts/integration-fields';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { KodaError } from '../../kernel';
import { local } from './flow';
import type { IntegrationAccountDeps } from './ports';

type Input = KodaInputs['integrations']['takeCopied'];
type Output = KodaOutputs['integrations']['takeCopied'];
type Deps = Pick<IntegrationAccountDeps, 'catalogue' | 'secrets' | 'clipboard' | 'clock' | 'feed'>;

/** As long as a Secure Form waits (L03 §4.2). */
const WATCH_MS = 30 * 60_000;

interface Watch {
  id: string;
  method: Input['method'];
  /** What the clipboard held at `begin`, or what was taken last: a digest, never the text. */
  seen: string | null;
  until: number;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * What the person copies at a service, without pasting it (L16 §5.1.1). Koda looks only after the
 * person opened the page of that service from its dialog, and takes only a new text that has the
 * shape of a field of that method. A secret goes into a Secure Form here and is never answered.
 */
export function copied(d: Deps) {
  const watches = new Map<string, Watch>();

  function fieldsOf({ id, method }: Pick<Input, 'id' | 'method'>) {
    const auth = d.catalogue.get(id).auth.find((entry) => entry.type === method);
    return auth ? copiedFields(id, auth) : [];
  }

  async function look(fields: ConnectField[]) {
    if (!fields.length || !d.clipboard) return null;
    try {
      return await d.clipboard(fields.map(({ shape }) => `(?:${shape})`).join('|'));
    } catch (error) {
      // A Core without a desktop has no clipboard. The person pastes there.
      if (error instanceof KodaError && error.code === 'core.no_host') return null;
      throw error;
    }
  }

  async function keep(
    { id, method }: Input,
    field: ConnectField,
    value: string,
    c: ConnectionCaller,
  ) {
    const { api } = d.secrets;
    const form = await api.createForm(
      {
        purposeKey: method === 'byo-oauth' ? 'integrations.client' : 'integrations.connect',
        target: { kind: 'integration-connect', id },
        fields: [
          {
            name: field.name,
            label: field.name,
            labelKey: field.label.key,
            kind: 'secret',
            required: true,
            secretKind: 'api-key',
          },
        ],
      },
      c.principal,
      c.clientId,
    );
    const { requestId } = form.value;
    await api.submitForm({ requestId, values: { [field.name]: value } }, c.principal, c.clientId);
    return requestId;
  }

  const answer = (found: Output['value']['found']): Output => ({
    value: { found },
    changeSeq: d.feed.head(),
  });

  return {
    async takeCopied(input: Input, caller: ConnectionCaller): Promise<Output> {
      local(caller);
      const { id, method, begin } = input;
      const fields = fieldsOf(input);
      if (begin) {
        const held = await look(fields);
        const seen = held === null ? null : digest(held);
        watches.set(caller.clientId, { id, method, seen, until: d.clock.now() + WATCH_MS });
        return answer(null);
      }
      const watch = watches.get(caller.clientId);
      if (!watch || watch.id !== id || watch.method !== method) return answer(null);
      if (watch.until <= d.clock.now()) {
        watches.delete(caller.clientId);
        return answer(null);
      }
      const text = await look(fields);
      const field = fields.find(({ shape }) => text && new RegExp(`^(?:${shape})$`).test(text));
      if (!text || !field) return answer(null);
      const before = watch.seen;
      const now = digest(text);
      if (now === before) return answer(null);
      watch.seen = now;
      if (!field.secret) return answer({ field: field.name, value: text });
      try {
        return answer({
          field: field.name,
          secretFormId: await keep(input, field, text, caller),
        });
      } catch (error) {
        // A locked vault took nothing, so the same text counts when the person comes back.
        watch.seen = before;
        throw error;
      }
    },
    forget: (clientId: string) => void watches.delete(clientId),
  };
}
