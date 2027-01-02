import type { EffortLevel } from '@koda/contracts/entities/model';
import { expect } from 'vitest';
import { modelDirectoryOf } from '../../src/core/api/compose/catalogue';
import { late } from '../../src/core/api/compose/late';
import { catalogueLookupOf } from '../../src/core/api/compose/providers';
import { createCatalogue, createResources, resourceDirs } from '../../src/core/catalogue';
import { createEventStore, createKernelMeta } from '../../src/core/db';
import type { MigratedTestDb } from '../../src/core/db/testing';
import { createDomainBus } from '../../src/core/kernel';
import type { CliListing, Providers } from '../../src/core/providers';
import { providersHarness } from '../../src/core/providers/test-harness';

const LOCAL = { principal: 'local-desktop' } as const;

/** Providers and the catalogue as the Core composes them, with the bundled facts of the models. */
export function modelLevels(t: MigratedTestDb) {
  const providers = late<Pick<Providers, 'directory'>>('providers');
  const catalogue = createCatalogue({
    ...{ db: t.db, feed: t.feed, clock: t.clock, ids: t.ids, logger: t.logger },
    meta: createKernelMeta(t),
    domainBus: createDomainBus(),
    events: createEventStore(t),
    resources: createResources(resourceDirs(import.meta.url)),
    fetch: { fetchCatalogue: () => Promise.reject(new Error('no network')) },
    settings: { refreshHours: async () => 24, networkRefresh: async () => false },
    directory: modelDirectoryOf(providers),
  });
  const h = providersHarness(t, { catalogue: catalogueLookupOf(catalogue) });
  providers.set(h.providers);
  h.providers.start({ safeMode: false });

  function seeded(brand: 'anthropic' | 'openai') {
    const row = h.providers.directory.connections().find((c) => c.brand === brand);
    if (!row) throw new Error('seed missing');
    return row.id;
  }

  /** The models of a vendor with an API key. */
  async function withKey(brand: 'anthropic' | 'openai', listing: (typeof h.net.state)['listing']) {
    h.net.state.listing = listing;
    const connectionId = seeded(brand);
    const secretFormId = h.vault.form('sk-proj-0123456789abcdef');
    h.providers.facade.addCredential(
      { connectionId, kind: 'api-key', label: 'Main', secretFormId },
      LOCAL,
    );
    await h.providers.settled();
    return reader(connectionId);
  }

  /** The models of a subscription, as its program lists them. */
  async function withProgram(
    brand: 'anthropic' | 'openai',
    runtime: 'claude-cli' | 'codex',
    listing: CliListing[],
  ) {
    const connectionId = seeded(brand);
    const id = t.ids.next('crd');
    t.db.conn
      .prepare(
        `insert into provider_credentials (id,connection_id,kind,label,runtime,status,created_at,updated_at)
       values(?,?,'cli','Login',?,'ok',0,0)`,
      )
      .run(id, connectionId, runtime);
    t.db.conn
      .prepare('update provider_connections set default_credential_id=? where id=?')
      .run(id, connectionId);
    const state = { listing };
    h.providers.attachCli({
      probe: async () => ({ signedIn: true, models: 1, listing: state.listing }),
      quota: async () => [],
      expired: () => {},
      remove: () => {},
      bind: () => {},
      login: () => Promise.reject(new Error('unused')),
      addAgent: () => Promise.reject(new Error('unused')),
    });
    const sync = () => h.providers.facade.syncModels({ connectionId }, LOCAL);
    await sync();
    return { ...reader(connectionId), state, sync };
  }

  function reader(connectionId: string) {
    const stored = (slug: string) => {
      const profile = h.providers.directory.model(`${connectionId}:${slug}`)?.profile;
      if (!profile) throw new Error(`no model ${slug}`);
      return profile;
    };
    return {
      stored,
      /** What the slider reads, which must be what a call reads. */
      levels(slug: string) {
        const { efforts } = stored(slug);
        const shown = catalogue.api.profile({ modelId: `${connectionId}:${slug}` });
        expect(shown.efforts, slug).toEqual(efforts);
        return efforts;
      },
      native: (slug: string, level: EffortLevel) => catalogue.effort.native(stored(slug), level),
      resolve: (slug: string, effort: EffortLevel) =>
        catalogue.api.resolveEffort({ modelId: `${connectionId}:${slug}`, effort }).effective,
    };
  }

  return {
    withKey,
    withProgram,
    async close() {
      h.providers.stop();
      await h.providers.settled();
      catalogue.stop();
    },
  };
}
