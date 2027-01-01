import * as z from 'zod';
import { allowedAcpEnvName } from '@koda/contracts/security/acp-env';
export { allowedAcpEnvName };
import {
  AcpAgentSchema,
  EnvNameSchema,
  type AcpAgent,
} from '@koda/contracts/entities/runtime-access';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import { PROVIDER_LIMITS } from '@koda/contracts/entities/provider';
import { KodaError } from '../../kernel';
import type { RuntimesService } from '../ports';
import type { InstallDeps, Machine } from './ports';
import { authorized, changed, digest, sign } from './authority';
import { builtins } from './registry';

// Both runtimes.list and runtimes.detect return at most 500 installations.
const maxDefinitions = 500 - builtins.length;

const pair = z.object({ key: EnvNameSchema, ref: SecretRefSchema });
const envSchema = z.array(pair).max(64);
function allowed(name: string) {
  if (!allowedAcpEnvName(name)) throw new KodaError('runtime.blocked_by_policy');
}
export function agent(d: InstallDeps, id: string) {
  const raw = d.db.conn.prepare('select * from acp_agents where id=?').get(id);
  if (!raw) throw new KodaError('provider.not_found');
  const row = z
    .object({
      id: z.string(),
      name: z.string(),
      command: z.string(),
      args_json: z.string(),
      env_json: z.string(),
      connection_id: z.string(),
      registry_id: z.string().nullable(),
      trusted_at: z.number().nullable(),
    })
    .parse(raw);
  const args = AcpAgentSchema.shape.args.parse(JSON.parse(row.args_json)),
    env = envSchema.parse(JSON.parse(row.env_json));
  const reviewHash = digest([
    id,
    row.connection_id,
    row.registry_id,
    row.name,
    row.command,
    args,
    env,
  ]);
  const trusted = row.trusted_at !== null && authorized(d, id, reviewHash);
  const view: AcpAgent = AcpAgentSchema.parse({
    id,
    connectionId: row.connection_id,
    ...(row.registry_id ? { registryId: row.registry_id } : {}),
    name: row.name,
    command: row.command,
    args,
    env: env.map((p) => p.key),
    trusted,
    reviewHash,
  });
  return { view, env };
}
export function reviewed(d: InstallDeps, id: string) {
  const { view, env } = agent(d, id);
  if (!view.trusted) throw new KodaError('runtime.blocked_by_policy');
  for (const { key, ref } of env) {
    allowed(key);
    if (
      !d.db.conn
        .prepare("select 1 from secrets where id=? and owner_kind='provider' and owner_id=?")
        .get(ref.slice('secret://'.length), id)
    )
      throw new KodaError('secret.not_found');
  }
  const google = /gemini|google|antigravity/i.test(
    [view.command, ...view.args, view.registryId, view.name].join(' '),
  );
  if (google && !view.env.includes('GEMINI_API_KEY'))
    throw new KodaError('runtime.blocked_by_policy');
  return { view, refs: Object.fromEntries(env.map((p) => [p.key, p.ref])), google };
}
export function acp(
  d: InstallDeps,
  local: Machine,
): Pick<RuntimesService, 'addAcpAgent' | 'trustAcpAgent'> {
  return {
    addAcpAgent(input, caller) {
      if (
        [input.command, input.name, input.registryId ?? '', ...(input.args ?? [])].some(
          (v) => v.includes('\0') || d.redactor.containsSecret(v),
        )
      )
        throw new KodaError('runtime.blocked_by_policy');
      const command = local.executable(input.command).path;
      const id = d.ids.next('acp'),
        connection = input.connectionId ?? d.ids.next('prv'),
        now = d.clock.now();
      const names = new Set<string>();
      for (const entry of input.env ?? []) {
        const key = entry.key.toUpperCase();
        if (names.has(key)) throw new KodaError('runtime.blocked_by_policy');
        names.add(key);
        allowed(entry.key);
        d.secrets.authorizeForm(entry.secretFormId, caller.clientId, {
          kind: 'provider-credential',
          ...(input.connectionId ? { id: input.connectionId } : {}),
        });
      }
      return d.db.write((tx) => {
        if (
          Number(tx.conn.prepare('select count(*) from acp_agents').pluck().get()) >= maxDefinitions
        )
          throw new KodaError('provider.limit_reached', { params: { limit: maxDefinitions } });
        if (!input.connectionId) {
          if (
            Number(tx.conn.prepare('select count(*) from provider_connections').pluck().get()) >=
            PROVIDER_LIMITS.connections
          )
            throw new KodaError('provider.limit_reached', {
              params: { limit: PROVIDER_LIMITS.connections },
            });
          if (
            tx.conn
              .prepare('select 1 from provider_connections where lower(name)=lower(?)')
              .get(input.name)
          )
            throw new KodaError('provider.label_taken');
          tx.conn
            .prepare(
              "insert into provider_connections (id,brand,name,created_at,updated_at) values(?,'acp',?,?,?)",
            )
            .run(connection, input.name, now, now);
        } else if (
          !tx.conn
            .prepare("select 1 from provider_connections where id=? and brand='acp'")
            .get(connection)
        )
          throw new KodaError('provider.subscription_unsupported');
        const env = (input.env ?? []).map(({ key, secretFormId }) => {
          const refs = Object.values(
            d.secrets.claimForm(tx, secretFormId, { ownerKind: 'provider', ownerId: id }),
          );
          if (refs.length !== 1) throw new KodaError('secure_form.not_found');
          return pair.parse({ key, ref: refs[0] });
        });
        tx.conn
          .prepare(
            'insert into acp_agents (id,connection_id,registry_id,name,command,args_json,env_json,created_at) values(?,?,?,?,?,?,?,?)',
          )
          .run(
            id,
            connection,
            input.registryId ?? null,
            input.name,
            command,
            JSON.stringify(input.args ?? []),
            JSON.stringify(env),
            now,
          );
        return { value: agent(d, id).view, changeSeq: changed(d, tx, connection) };
      });
    },
    async trustAcpAgent({ id, reviewHash }) {
      const assertCurrent = () => {
        const { view } = agent(d, id);
        if (view.reviewHash !== reviewHash || local.executable(view.command).path !== view.command)
          throw new KodaError('runtime.ack_stale');
      };
      assertCurrent();
      const changeSeq = await sign(d, id, reviewHash, (tx) => {
        assertCurrent();
        tx.conn.prepare('update acp_agents set trusted_at=? where id=?').run(d.clock.now(), id);
        return changed(d, tx);
      });
      return { value: agent(d, id).view, changeSeq };
    },
  };
}
