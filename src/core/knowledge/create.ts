import { basename } from 'node:path';
import { admission, bind, reading, type Source } from './admission';
import { type KnowledgeItem } from '@koda/contracts/entities/knowledge';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { address, refOf } from './fetch';
import { checkRoot } from './folder';
import {
  agent,
  local,
  invalidate,
  requireItem,
  uploadOwner,
  view,
  selection as picks,
  type Item,
  type Service,
} from './records';
import { enqueue } from './states';
import { needsReading } from './media';
import { supported } from './convert';
import { connectors, isForge } from './connectors';
import type { KnowledgeDeps, KnowledgeModule } from './ports';

export function additions(d: KnowledgeDeps) {
  const { link, importLink, importFile, copyItems } = admission(d);
  const conn = d.db.conn,
    accounts = connectors(d.accounts);
  function add(agentId: string, source: Source) {
    return d.db.write((tx) => {
      const item = bind(d, tx, agentId, source);
      return { value: view(d, item), changeSeq: invalidate(d, tx, agentId) };
    });
  }
  async function folder(grant: string, caller: ContextCaller) {
    local(caller);
    const picked = d.paths.redeem(grant, caller.clientId);
    if (picked.kind !== 'directory') throw new KodaError('path.grant_invalid');
    return checkRoot(picked.path, d.allowed);
  }
  async function repo(
    input: Pick<Parameters<Service['addRepo']>[0], 'source' | 'ref'>,
    caller: ContextCaller,
  ): Promise<Source> {
    const { source, ref } = input;
    const location =
      'grant' in source ? await folder(source.grant, caller) : address(d, source.url, true);
    const account = 'accountId' in source ? source.accountId : undefined;
    const brand = account
      ? d.accounts().find((a) => a.id === account && isForge(a.brand))?.brand
      : undefined;
    if (account && !brand) throw new KodaError('integrations.account_expired');
    return {
      kind: 'repo',
      origin: 'git',
      location,
      name: basename(location) || location,
      selection: JSON.stringify({ ref: refOf(ref) }),
      account,
      ...(brand ? { brand } : {}),
    };
  }
  function upload(file: UploadRef, media: ReturnType<typeof reading>): Source {
    if (file.sizeBytes > 100000000) throw new KodaError('knowledge.too_large');
    if (!supported(file.mime)) throw new KodaError('knowledge.unsupported_type');
    needsReading(file.mime, media.mode, media.transcribe);
    return {
      kind: 'file',
      origin: 'upload',
      name: file.name,
      location: file.name,
      blob: file.blobId,
      size: file.sizeBytes,
      media,
    };
  }
  const prepare: KnowledgeModule['prepare'] = async (items, caller) => {
    const ready: ((tx: WriteTx, agentId: string) => void)[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.uploadId) {
        const file = d.claims.inspect(caller.principal, item.uploadId);
        ready.push((tx, agentId) => {
          const src = upload(file, reading(d, agentId, item, caller));
          const row = bind(d, tx, agentId, src);
          d.claims.claim(tx, caller.principal, file.uploadId, {
            kind: 'knowledge_item',
            id: row.id,
          });
        });
      } else if (item.kind === 'link') {
        const url = address(d, item.location);
        ready.push((tx, agentId) => bind(d, tx, agentId, link(agentId, url)));
      } else if (item.kind === 'folder' && item.grant) {
        const location = await folder(item.grant, caller);
        ready.push((tx, agentId) =>
          bind(d, tx, agentId, {
            kind: 'folder',
            origin: 'local-folder',
            location,
            name: basename(location),
          }),
        );
      } else if (item.kind === 'repo') {
        if (!item.grant) local(caller);
        const source = await repo(
          { source: item.grant ? { grant: item.grant } : { url: item.location } },
          caller,
        );
        ready.push((tx, agentId) => bind(d, tx, agentId, source));
      } else throw new KodaError('rpc.invalid_input');
    }
    return {
      bind(tx, agentId) {
        for (const save of ready) save(tx, agentId);
        if (ready.length) invalidate(d, tx, agentId);
      },
      async dispose() {
        ready.length = 0;
      },
    };
  };
  const commands: Pick<
    Service,
    'addFiles' | 'addLink' | 'addFolder' | 'addRepo' | 'sources' | 'sourceBrowse' | 'connect'
  > = {
    async addFiles(input, caller) {
      const { agentId, uploads } = input;
      const media = reading(d, agentId, input, caller);
      agent(d, agentId);
      await d.quota.ensureMeasured(agentId);
      return d.db.write((tx) => {
        const items: KnowledgeItem[] = [],
          skipped: { uploadId: string; code: 'knowledge.duplicate'; existingId: string }[] = [];
        for (const ref of uploads) {
          const file = d.claims.inspect(caller.principal, ref.uploadId);
          if (file.blobId !== ref.blobId) throw new KodaError('upload.not_found');
          const existing = uploadOwner(tx, agentId, file.blobId);
          if (existing && existing.status !== 'deleting') {
            skipped.push({
              uploadId: file.uploadId,
              existingId: existing.id,
              code: 'knowledge.duplicate',
            });
            continue;
          }
          const source = upload(file, media);
          if (!existing) d.quota.assertQuota(agentId, file.sizeBytes);
          const row = bind(d, tx, agentId, source);
          d.claims.claim(tx, caller.principal, file.uploadId, {
            kind: 'knowledge_item',
            id: row.id,
          });
          items.push(view(d, row));
        }
        return { value: { items, skipped }, changeSeq: invalidate(d, tx, agentId) };
      });
    },
    async addLink({ agentId, url }) {
      return add(agentId, link(agentId, url));
    },
    async addFolder({ agentId, grant, include = [] }, caller) {
      const location = await folder(grant, caller);
      return add(agentId, {
        kind: 'folder',
        origin: 'local-folder',
        location,
        name: basename(location) || location,
        selection: JSON.stringify({ include }),
      });
    },
    async addRepo(input, caller) {
      return add(input.agentId, await repo(input, caller));
    },
    sources() {
      return accounts.sources();
    },
    async sourceBrowse(input, caller) {
      local(caller);
      return { entries: await accounts.require(input.brand, input.accountId).browse(input) };
    },
    async connect({ agentId, brand, accountId, selection }) {
      accounts.require(brand, accountId);
      const identity = (items: readonly { externalId: string }[]) =>
        JSON.stringify(items.map((item) => item.externalId).sort());
      const key = identity(selection);
      const detached = conn
        .prepare(
          "SELECT * FROM knowledge_items WHERE agent_id=? AND origin='connector' AND source_brand=? AND source_account_id IS NULL AND status!='deleting' ORDER BY added_at,id",
        )
        .all(agentId, brand) as Item[];
      const restore = detached.find((i) => identity(picks(i)) === key);
      if (restore)
        return d.db.write((tx) => {
          // Change tokens and cursors belong to the revoked account.
          tx.conn
            .prepare(
              'UPDATE knowledge_items SET source_account_id=?,source_selection=?,sync_cursor=null WHERE id=?',
            )
            .run(accountId, JSON.stringify(selection), restore.id);
          enqueue(d, tx, restore);
          return {
            value: view(d, requireItem(d, restore.id)),
            changeSeq: invalidate(d, tx, agentId),
          };
        });
      return add(agentId, {
        kind: 'folder',
        origin: 'connector',
        name: selection[0]!.name,
        location: brand,
        brand,
        account: accountId,
        selection: JSON.stringify(selection),
      });
    },
  };
  return { commands, prepare, copyItems, importFile, importLink };
}
