import { postgresDestination } from '../connections/postgres';
import { maskKey } from '../../mask-key';
import { fail, optionalKey, record, result, str } from '../kernel';
import type { MockSecureForm, ScriptedOutcome } from '../providers-state';
import type { MockContext, MockHandlers } from './types';

/** L03 §2: a form expires 30 minutes after it is created. */
const FORM_TTL_MS = 30 * 60_000;

/**
 * What the typed key would do at the provider (M2 breakdown §3 R-a "Scripted outcomes"): `invalid`
 * or `wrong` → 401, `timeout` → no answer, anything else → 200. Only this classification and the
 * masked hint are kept; the value is dropped before the handler returns.
 */
export function classifyKey(value: string): ScriptedOutcome {
  if (/invalid|wrong/i.test(value)) return 'auth';
  if (/timeout/i.test(value)) return 'timeout';
  return 'ok';
}

/** The API credential of Jira is one JSON secret, as the Core reads it (R4281). */
function classifyJira(value: string): ScriptedOutcome {
  try {
    const { site, email, token, ...rest } = record(JSON.parse(value));
    const fits =
      Object.keys(rest).length === 0 &&
      /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/.test(String(site)) &&
      /^[^\s:@]+@[^\s:@]+$/.test(String(email)) &&
      /^[!-~]{8,2048}$/.test(String(token));
    return fits ? classifyKey(String(token)) : 'auth';
  } catch {
    return 'auth';
  }
}

const isJira = ({ state }: MockContext, { targetId }: MockSecureForm) =>
  state.connections.catalogue.get('jira')?.view.accounts.some(({ id }) => id === targetId) === true;

function form(
  forms: Map<string, MockSecureForm>,
  id: string,
  now: number,
  clientId: string,
): MockSecureForm {
  const found = forms.get(id);
  if (!found || found.clientId !== clientId) fail('secure_form.not_found', id);
  if (found.state === 'pending' && now >= found.expiresAt) fail('secure_form.expired', id);
  if (found.state !== 'pending') fail('secure_form.answered', id);
  return found;
}

/**
 * The `ui` Secure Form of L03 §5.4 (`secrets.createForm`, `submitRequested`, `cancelRequested`):
 * enough for a key typed in onboarding or the Providers page to reach `providers.test({ draft })`
 * and `providers.addCredential` by `secretFormId`. Like the Core, the mock stores no value
 * (`submitRequested` is `sensitive`, L01 §5.10): it keeps a hint and a scripted outcome, plus the destination for reviewed PostgreSQL connections.
 */
export const secretHandlers: MockHandlers = {
  'secrets.createForm': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'secrets.createForm', () => {
      const fields = Array.isArray(input.fields) ? input.fields : [];
      const id = ctx.kernel.newId('sfm');
      ctx.state.providers.forms.set(id, {
        id,
        clientId: ctx.clientId,
        kind: str(record(input.target), 'kind'),
        targetId:
          typeof record(input.target).id === 'string' ? str(record(input.target), 'id') : undefined,
        purpose: str(input, 'purposeKey'),
        secretFields: fields
          .filter((field) => record(field).kind === 'secret')
          .map((field) => str(record(field), 'name')),
        fieldNames: fields.map((field) => String(record(field).name)),
        state: 'pending',
        expiresAt: ctx.kernel.now() + FORM_TTL_MS,
        hint: null,
        outcome: null,
        claimed: false,
      });
      return result({ requestId: id }, ctx.kernel.change('vault', null));
    }),
  'secrets.submitRequested': async (input, ctx) => {
    const target = form(
      ctx.state.providers.forms,
      str(input, 'requestId'),
      ctx.kernel.now(),
      ctx.clientId,
    );
    const values: Record<string, unknown> =
      typeof input.value === 'string'
        ? { [target.fieldNames[0] ?? 'value']: input.value }
        : record(input.values);
    const names = Object.keys(values);
    if (names.some((name) => !target.fieldNames.includes(name)))
      fail('rpc.invalid_input', 'field names do not match the form');
    const first = values[target.fieldNames[0] ?? ''];
    if (typeof first !== 'string' || first.length === 0)
      fail('rpc.invalid_input', 'a required field is missing');
    if (
      target.kind === 'integration-connect' &&
      target.targetId === 'postgres' &&
      target.fieldNames[0] === 'connectionString'
    ) {
      const pg = await postgresDestination(first);
      form(ctx.state.providers.forms, target.id, ctx.kernel.now(), ctx.clientId);
      if (pg) target.postgres = pg;
    }
    target.hint = target.kind === 'provider-credential' ? maskKey(first) : null;
    target.outcome = isJira(ctx, target) ? classifyJira(first) : classifyKey(first);
    if (!ctx.state.skips?.has('secure-form.submitted')) target.state = 'submitted';
    target.onSubmit?.();
    const refs = Object.fromEntries(
      names.map((name) => [name, `secret://${ctx.kernel.newId('sec')}`]),
    );
    return result({ ok: true, refs }, ctx.kernel.change('vault', null));
  },
  'secrets.cancelRequested': (input, ctx) => {
    const target = form(
      ctx.state.providers.forms,
      str(input, 'requestId'),
      ctx.kernel.now(),
      ctx.clientId,
    );
    if (!ctx.state.skips?.has('secure-form.cancelled')) target.state = 'cancelled';
    return result({ ok: true }, ctx.kernel.change('vault', null));
  },
};
