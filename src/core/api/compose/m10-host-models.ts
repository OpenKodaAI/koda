import { BRANDS } from '@koda/contracts/providers/brands';
import { ProviderBrandSchema } from '@koda/contracts/entities/provider';
import type { BundleLogin } from '@koda/contracts/link/logins';
import type { BundleModel, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { asKodaError } from '../../kernel';
import type { ProviderNet } from '../../providers';
import { writeLogin, type HostPrograms } from './m10-host-logins';
import type { Kernel } from './types';

/**
 * The models of a run on a host (L24b §5.15). The desktop chose them, with their prices and with
 * the accounts that pay. This Core has no provider of its own: it writes down what the bundle says
 * and asks nobody else.
 */

const REACH_MS = 5_000;
/** The server did not answer. Every other error is an answer. */
const SILENT = new Set(['provider.unreachable', 'provider.local_unreachable', 'provider.timeout']);

const partsOf = (modelId: string) => {
  const at = modelId.indexOf(':');
  return { connectionId: modelId.slice(0, at), slug: modelId.slice(at + 1) };
};
const secretOf = (ref: string) => ref.replace('secret://', '');
/** One account of the desktop is one credential here, whichever bundle names it. */
export const accountOf = ({
  modelId,
  credentialRef,
  loginId,
}: Pick<BundleModel, 'modelId'> & {
  credentialRef?: string | undefined;
  loginId?: string | undefined;
}) =>
  loginId ??
  `crd_${(credentialRef ? secretOf(credentialRef) : partsOf(modelId).connectionId).slice(4)}`;
const kindOf = ({ connection, credentialRef }: BundleModel) =>
  connection.kind === 'local' ? 'local' : credentialRef ? 'api-key' : 'none';

/**
 * Asks the server of each connection once, without the key. An agent program asks its vendor by
 * itself, so there the question is whether the program is here.
 */
export function reachableModels(
  net: Pick<ProviderNet, 'probe'>,
  programs: () => Pick<HostPrograms, 'present'>,
) {
  async function answers(model: BundleModel): Promise<boolean> {
    const { kind } = model.connection;
    const brand = ProviderBrandSchema.parse(model.connection.brand);
    const baseUrl = model.connection.baseUrl ?? BRANDS[brand].defaultBaseUrl;
    if (kind === 'acp' || baseUrl === null) return false;
    const target = {
      ...{ connectionId: partsOf(model.modelId).connectionId, brand },
      ...{ baseUrl, credentialId: null, secret: null },
      credentialKind: kind === 'local' ? ('local' as const) : ('none' as const),
    };
    try {
      await net.probe(target, { timeoutMs: REACH_MS });
      return true;
    } catch (error) {
      return !SILENT.has(asKodaError(error).code);
    }
  }
  return async (
    models: readonly BundleModel[],
    logins: readonly BundleLogin[],
  ): Promise<ReadonlySet<string>> => {
    const asked = new Map<string, Promise<boolean>>();
    const found = await Promise.all(
      models.map(async (model) => {
        const login = logins.find(({ credentialId }) => credentialId === model.loginId);
        const at = login?.installation ?? partsOf(model.modelId).connectionId;
        const ask = login ? programs().present(login.installation) : answers(model);
        const answer = asked.get(at) ?? ask.catch(() => false);
        asked.set(at, answer);
        return (await answer) ? [model.modelId] : [];
      }),
    );
    return new Set(found.flat());
  };
}

export function writeModels(
  k: Pick<Kernel, 'clock'>,
  tx: WriteTx,
  { prices, logins }: RunBundleV1,
  chain: readonly BundleModel[],
): void {
  const now = k.clock.now();
  const at = { now };
  for (const { id, version, rule } of prices)
    // A rule never changes. A new price has a new id.
    tx.conn
      .prepare(
        `insert or ignore into price_rules
           (id, catalogue_key, version, effective_from, source, rule_json, created_at)
           values (?, ?, ?, 0, 'koda', ?, ?)`,
      )
      .run(id, id, version, JSON.stringify(rule), now);
  const priceOf = new Map(prices.map(({ id, modelId }) => [modelId, id]));
  // Backwards, so that the model that is asked first decides which account its connection uses.
  for (const model of [...chain].reverse()) {
    const { connectionId, slug } = partsOf(model.modelId);
    const { brand, label, baseUrl } = model.connection;
    const credential = accountOf(model);
    const login = logins.find(({ credentialId }) => credentialId === model.loginId);
    tx.conn
      .prepare(
        `insert into provider_connections
           (id, brand, name, base_url, enabled, models_synced_at, created_at, updated_at)
           values (@connectionId, @brand, @label, @baseUrl, 1, @now, @now, @now)
         on conflict (id) do update set brand = @brand, name = @label, base_url = @baseUrl,
           enabled = 1, updated_at = @now`,
      )
      .run({ ...at, connectionId, brand, label, baseUrl: baseUrl ?? null });
    // Nobody reads the names of these accounts, and two of them may pay for one connection.
    if (login) writeLogin(tx, now, connectionId, login);
    else
      tx.conn
        .prepare(
          `insert into provider_credentials
             (id, connection_id, kind, label, secret_id, status, created_at, updated_at)
             values (@credential, @connectionId, @kind, @credential, @secret, 'ok', @now, @now)
           on conflict (id) do update set connection_id = @connectionId, kind = @kind,
             secret_id = @secret, status = 'ok', last_error = null, updated_at = @now`,
        )
        .run({
          ...{ ...at, credential, connectionId, kind: kindOf(model) },
          secret: model.credentialRef ? secretOf(model.credentialRef) : null,
        });
    tx.conn
      .prepare('update provider_connections set default_credential_id = ? where id = ?')
      .run(credential, connectionId);
    tx.conn
      .prepare(
        `insert into models (id, connection_id, slug, catalogue_key, profile_json, profile_source,
           enabled, available, synced_at)
           values (@id, @connectionId, @slug, @price, @profile, 'catalogue', 1, 1, @now)
         on conflict (id) do update set catalogue_key = @price, profile_json = @profile,
           enabled = 1, available = 1, synced_at = @now`,
      )
      .run({
        ...{ ...at, id: model.modelId, connectionId, slug },
        price: priceOf.get(model.modelId) ?? null,
        profile: JSON.stringify(model.profile),
      });
  }
}
