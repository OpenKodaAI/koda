import type { Principal } from '@koda/contracts/principal';
import type { SkillPlacement, SkillForm } from '@koda/contracts/entities/skills';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { readVerified } from './files';
import { fromUploads, sameFiles } from './attachments';
import {
  checkName,
  command,
  DAY,
  editable,
  event,
  placement,
  read,
  reviewable,
  taken,
  type Context,
  type Draft,
  type Row,
} from './records';
import { append, create, purge } from './versions';
import { replacePending } from './approvals';
import { view } from './queries';
import { reviseDisabledAgents, setEnabled } from './enabled';

type Changes = Pick<
  ContextService<'skills'>,
  | 'create'
  | 'update'
  | 'restoreVersion'
  | 'duplicate'
  | 'copy'
  | 'move'
  | 'delete'
  | 'restore'
  | 'setEnabled'
  | 'trustScripts'
>;

export function unique(ctx: Context, base: string, target: SkillPlacement) {
  const root =
    base
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'skill';
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? '' : '-' + i;
    const candidate = root.slice(0, 48 - suffix.length).replace(/-+$/, '') + suffix;
    if (!taken(ctx, candidate, target)) return candidate;
  }
}

export function copy(
  ctx: Context,
  tx: WriteTx,
  source: Row,
  target: SkillPlacement,
  principal: Principal,
  name: string,
  title: string,
) {
  const draft = {
    ...source,
    name,
    title,
    trusted: source.trusted && principal === 'local-desktop',
  };
  const row = create(ctx, tx, draft, {
    principal,
    source: 'custom',
    target,
    origin: { kind: 'copy', from: source.id },
  });
  if (target.scope === 'agent' && !source.agentId)
    setEnabled(ctx, tx, target.agentId, source.id, false, principal);
  return row;
}

export function relocate(ctx: Context, tx: WriteTx, row: Row, target: SkillPlacement) {
  const next = target.scope === 'agent' ? target.agentId : null;
  tx.conn
    .prepare('update skills set scope=?,agent_id=?,updated_at=? where id=?')
    .run(target.scope, next, ctx.clock.now(), row.id);
  if (next) {
    reviseDisabledAgents(ctx, tx, row.id);
    tx.conn.prepare('delete from agent_disabled_skills where skill_id=?').run(row.id);
  }
  if (row.agentId && row.agentId !== next)
    ctx.feed.append(tx, [{ topic: 'agents', entityId: row.agentId, op: 'upsert' }]);
}

function cleanForm(ctx: Context, form: SkillForm) {
  if (ctx.redact(JSON.stringify(form)) !== JSON.stringify(form))
    throw new KodaError('skill.invalid');
  return {
    name: form.name,
    title: form.title,
    description: form.description,
    instructions: form.instructions,
    tools: form.tools,
  };
}

export function changes(ctx: Context): Changes {
  const current = (id: string) => editable(read(ctx, id));
  return {
    async create({ form, files = [] }, { principal }) {
      const target = placement(form);
      const upload = await fromUploads(ctx, principal, form, files);
      const draft: Draft = {
        ...cleanForm(ctx, form),
        extra: {},
        files: upload.files,
        author: 'user',
        tainted: false,
        trusted: principal === 'local-desktop',
        runId: null,
        note: null,
      };
      return command(ctx, (tx) => {
        upload.claim(tx);
        return view(ctx, create(ctx, tx, draft, { principal, source: 'custom', target }));
      });
    },
    async update({ id, baseVersion, form, files = [] }, { principal }) {
      const before = editable(reviewable(ctx, id, principal));
      const target = placement(form);
      const upload = await fromUploads(ctx, principal, form, files, before);
      return command(ctx, (tx) => {
        let row = editable(reviewable(ctx, id, principal));
        if (before.state !== row.state) throw new KodaError('db.conflict');
        if (row.currentVersion !== baseVersion || before.version !== baseVersion)
          throw new KodaError('db.conflict');
        const next = target.scope === 'agent' ? target.agentId : null;
        if (row.agentId !== next) {
          if (row.state !== 'active') throw new KodaError('skill.invalid');
          checkName(ctx, form.name, target, id);
          relocate(ctx, tx, row, target);
          row = read(ctx, id);
        }
        upload.claim(tx);
        const trusted =
          row.trusted && (principal === 'local-desktop' || sameFiles(row.files, upload.files));
        const draft: Draft = {
          ...cleanForm(ctx, form),
          files: upload.files,
          extra: row.extra,
          author: 'user',
          tainted: row.tainted,
          trusted,
          runId: null,
          note: null,
        };
        const saved = append(ctx, tx, row, draft, principal);
        if (saved.state === 'pending') replacePending(ctx, tx, id, saved);
        return view(ctx, saved);
      });
    },
    restoreVersion({ id, version }, { principal }) {
      return command(ctx, (tx) => {
        const row = current(id);
        const prior = read(ctx, id, version);
        const trusted = row.trusted && sameFiles(row.files, prior.files);
        return view(
          ctx,
          append(
            ctx,
            tx,
            row,
            { ...prior, trusted, author: 'user', runId: null, note: null },
            principal,
          ),
        );
      });
    },
    duplicate({ id }, { principal }) {
      return command(ctx, (tx) => {
        const row = read(ctx, id);
        const target = placement(row);
        return view(
          ctx,
          copy(ctx, tx, row, target, principal, unique(ctx, row.name + '-copy', target), row.title),
        );
      });
    },
    copy({ id, title, suffix, placement: target }, { principal }) {
      return command(ctx, (tx) => {
        const row = read(ctx, id);
        const name = unique(ctx, row.name + '-' + suffix, target);
        return view(ctx, copy(ctx, tx, row, target, principal, name, title));
      });
    },
    move({ id, placement: target }, { principal }) {
      return command(ctx, (tx) => {
        const row = current(id);
        if (row.agentId === (target.scope === 'agent' ? target.agentId : null))
          return view(ctx, row);
        checkName(ctx, row.name, target, id);
        relocate(ctx, tx, row, target);
        const relocated = read(ctx, id);
        const next = append(
          ctx,
          tx,
          relocated,
          { ...relocated, author: 'user', runId: null, note: null },
          principal,
        );
        event(ctx, tx, principal, 'skill.moved', next);
        return view(ctx, next);
      });
    },
    delete({ id }, { principal }) {
      return command(ctx, (tx) => {
        const row = editable(reviewable(ctx, id, principal));
        if (row.state === 'pending') {
          replacePending(ctx, tx, id);
          purge(ctx, tx, id);
        } else {
          const now = ctx.clock.now();
          tx.conn
            .prepare("update skills set state='deleted',deleted_at=?,updated_at=? where id=?")
            .run(now, now, id);
          reviseDisabledAgents(ctx, tx, id);
          event(ctx, tx, principal, 'skill.deleted', row);
        }
        return { ok: true as const };
      });
    },
    restore({ id }, { principal }) {
      return command(ctx, (tx) => {
        const row = editable(read(ctx, id, undefined, true));
        if (
          row.state !== 'deleted' ||
          row.deletedAt === null ||
          ctx.clock.now() - row.deletedAt > DAY
        )
          throw new KodaError('skill.not_found');
        checkName(ctx, row.name, placement(row), id);
        tx.conn
          .prepare("update skills set state='active',deleted_at=null,updated_at=? where id=?")
          .run(ctx.clock.now(), id);
        reviseDisabledAgents(ctx, tx, id);
        event(ctx, tx, principal, 'skill.restored', row);
        return { ok: true as const };
      });
    },
    setEnabled({ agentId, skillId, enabled }, { principal }) {
      return command(ctx, (tx) => {
        setEnabled(ctx, tx, agentId, skillId, enabled, principal);
        return { ok: true as const };
      });
    },
    async trustScripts({ id, version }, { principal }) {
      if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      const reviewed = current(id);
      if (reviewed.version !== version) throw new KodaError('db.conflict');
      for (const file of reviewed.files) await readVerified(ctx.blobs, file);
      return command(ctx, (tx) => {
        const row = current(id);
        if (row.version !== version || !sameFiles(row.files, reviewed.files))
          throw new KodaError('db.conflict');
        tx.conn
          .prepare('update skills set scripts_trusted=1,updated_at=? where id=?')
          .run(ctx.clock.now(), id);
        event(ctx, tx, principal, 'skill.scripts_trusted', row);
        return view(ctx, read(ctx, id));
      });
    },
  };
}
export function purgeDue(ctx: Context) {
  const ids = ctx.db.conn
    .prepare("select id from skills where state='deleted' and deleted_at<?")
    .pluck()
    .all(ctx.clock.now() - DAY) as string[];
  if (ids.length)
    ctx.db.write((tx) => {
      for (const id of ids) purge(ctx, tx, id);
    });
}
