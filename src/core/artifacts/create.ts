import { blockReader } from './block';
import { temporaryDownload } from './download';
import { KodaError } from '../kernel';
import { previewCache } from './cache';
import { catalog } from './catalog';
import { localFiles } from './commands';
import { snapshot } from './frame-source';
import { mirrors } from './mirrors';
import { forbidden } from './paths';
import type { ArtifactDeps, ArtifactsModule } from './ports';
import { changed, type Row } from './rows';
import { trash } from './trash';
import { release } from './versions';
import { watchers } from './watchers';
import type { Principal } from '@koda/contracts/principal';

type Guard = () => void;
type Operation<T> = (row: Row, check: Guard) => Promise<T>;
function onDesktop(principal: Principal) {
  if (principal !== 'local-desktop' && principal !== 'system') throw new KodaError('rpc.forbidden');
}

export function createArtifacts(deps: ArtifactDeps): ArtifactsModule {
  const app = catalog(deps);
  const { db } = app;
  const watches = watchers(deps, app);
  const files = localFiles(deps, app);
  const recycle = trash(deps, app);
  const mirror = mirrors(deps, db);
  const cached = previewCache(deps, app.convert);
  const result = <T>(value: T) => ({ value, changeSeq: deps.feed.head() });
  const ok = () => result({ ok: true as const });
  function locked<T>(
    id: string,
    principal: Principal,
    access: 'read' | 'write',
    run: Operation<T>,
  ) {
    const first = app.accessible(id, principal, access);
    return app.lock(first.agent_id, async () => {
      const check = () => {
        const row = app.accessible(id, principal, access);
        if (row.agent_id !== first.agent_id) forbidden();
      };
      check();
      const value = await run(db.get(id), check);
      check();
      return value;
    });
  }
  async function latest(row: Row, check: Guard, version?: number) {
    if (row.state === 'deleted') throw new KodaError('artifact.not_found');
    return mirror.fetch(row, db.version(row, version), check);
  }

  const service: ArtifactsModule['service'] = {
    async list(input, { principal }) {
      const check = () => deps.agents.assertAccess(input.agentId, principal, 'read');
      check();
      const liveUpdates = await watches.onList(input.agentId);
      check();
      return { ...db.list(input), liveUpdates };
    },
    ofConversation({ conversationId, limit }, { principal }) {
      const rows = db.ofConversation(conversationId);
      for (const agentId of new Set(rows.map((row) => row.agent_id)))
        deps.agents.assertAccess(agentId, principal, 'read');
      return { items: rows.slice(0, limit).map(db.view), total: rows.length };
    },
    get: ({ id }, { principal }) => db.detail(app.accessible(id, principal)),
    content: ({ id, version, purpose }, { principal }) =>
      locked(id, principal, 'read', async (row, check) => {
        const copy = await latest(row, check, version);
        const preview = await cached(row, copy, purpose);
        if (row.type !== 'page' || purpose !== 'viewer' || !principal.startsWith('device:'))
          return preview;
        if (!deps.frames || preview?.type !== 'page') return null;
        const document = await deps.frames.inline(snapshot(deps, row, copy, db.view(row), check));
        return { ...preview, ...document };
      }),
    async frameUrl({ id, version }, { principal, clientId }) {
      onDesktop(principal);
      return locked(id, principal, 'read', async (row, check) => {
        const copy = await latest(row, check, version);
        const source = snapshot(deps, row, copy, db.view(row), check);
        if (!deps.frames) throw new KodaError('artifact.preview_failed');
        return { url: await deps.frames.url(source, clientId) };
      });
    },
    async open({ id }, { principal }) {
      onDesktop(principal);
      await locked(id, principal, 'read', (row, check) => files.show(row, false, check));
      return ok();
    },
    async reveal({ id }, { principal }) {
      onDesktop(principal);
      await locked(id, principal, 'read', (row, check) => files.show(row, true, check));
      return ok();
    },
    download: ({ id, version }, { principal }) =>
      locked(id, principal, 'read', async (row, check) => {
        const copy = await latest(row, check, version);
        let blobId = copy.blob_id;
        if (principal.startsWith('device:') || !deps.bridge) {
          blobId ??= await temporaryDownload(deps, row, copy, principal, check);
          return result({ blobId, name: row.title, sizeBytes: copy.size_bytes });
        }
        if (!blobId) {
          if (copy.version !== row.current_version) throw new KodaError('artifact.no_version_copy');
          const file = await files.locate(row, 'read');
          if (file.hash !== copy.content_hash) forbidden();
        }
        check();
        const source = {
          ...(blobId ? { blobId } : { path: row.path }),
          check,
          hash: copy.content_hash,
          size: copy.size_bytes,
        };
        return result({ path: await deps.bridge.save(row.title, source) });
      }),
    rename: ({ id, title }, { principal }) =>
      locked(id, principal, 'write', async (row, check) =>
        result(await files.rename(row, title, check)),
      ),
    async delete({ ids }, { principal }) {
      for (const id of ids) app.accessible(id, principal, 'write');
      let freedBytes = 0;
      for (const id of new Set(ids))
        freedBytes += await locked(id, principal, 'write', recycle.remove);
      return result({ freedBytes });
    },
    async restore({ ids }, { principal }) {
      for (const id of ids) app.accessible(id, principal, 'write');
      const restored = [];
      for (const id of new Set(ids))
        restored.push(await locked(id, principal, 'write', recycle.restore));
      return result(restored);
    },
    restoreVersion: ({ id, version }, { principal }) =>
      locked(id, principal, 'write', async (row, check) =>
        result(await recycle.restore(row, check, version)),
      ),
    track: ({ agentId, path }, { principal }) =>
      app.lock(agentId, async () => result(await app.track(agentId, path, principal))),
    async rescan({ agentId }, { principal }) {
      deps.agents.assertAccess(agentId, principal, 'write');
      return result(await watches.scan(agentId));
    },
  };
  return {
    service,
    frames: {
      async register(input, caller) {
        onDesktop(caller.principal);
        const register = deps.frames?.register;
        if (!register) throw new KodaError('rpc.forbidden');
        if (input.kind === 'mcp-app') return register(input, caller);
        const { id, version } = input.artifactVersionId;
        return locked(id, caller.principal, 'read', async (row, check) => {
          const copy = await latest(row, check, version);
          return register(input, caller, snapshot(deps, row, copy, db.view(row), check));
        });
      },
    },
    search: db.search,
    register: app.register,
    create: app.create,
    scan: watches.scan,
    beginCliTurn: watches.beginCliTurn,
    forRun: app.forRun,
    blockSource: blockReader(deps, app, files),
    mirrored: { of: mirror.of, keep: mirror.keep },
    start: watches.start,
    refresh: watches.refresh,
    outputChanged: watches.outputChanged,
    retain: recycle.retain,
    async stop() {
      await watches.stop();
      await app.worker.close();
      await deps.frames?.stop?.();
    },
    resolveFrame: (input) => deps.frames?.resolve(input) ?? Promise.resolve(null),
    trashAgent(agentId) {
      return app.lock(agentId, () => recycle.trashAgent(agentId));
    },
    releaseAgent(tx, agentId) {
      const rows = tx.conn
        .prepare('select * from artifacts where agent_id=?')
        .all(agentId) as Row[];
      for (const row of rows) {
        for (const entry of db.versions(row.id)) release(deps, tx, row, entry);
        changed(deps, tx, { ...row, state: 'deleted' }, { reason: 'purged' });
      }
      tx.afterCommit(() => watches.forget(agentId));
    },
  };
}
