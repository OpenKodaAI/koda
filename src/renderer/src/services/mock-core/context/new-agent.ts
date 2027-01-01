import type { Agent, CreationForm } from '@koda/contracts/entities/agent';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import { checkMedia, folderRow, parseUrl } from './knowledge';
import { makeItem, mediaReading, indexItem, type KnowledgeRow } from './library';
import { draft, storeSkill } from './skill-library';

function prepareKnowledge(
  ctx: MockContext,
  id: string,
  item: CreationForm['knowledge'][number],
  used: Set<string>,
): KnowledgeRow {
  const { state } = ctx;
  if (item.kind === 'file' && item.uploadId) {
    const file = state.files.receipt(item.uploadId);
    if (used.has(item.uploadId)) fail('upload.not_found');
    used.add(item.uploadId);
    const media = mediaReading(state, id, item);
    checkMedia(file.mime, media);
    const row = makeItem(
      state,
      id,
      { kind: 'file', origin: 'upload', name: file.name, location: file.name },
      [{ name: file.name, bytes: state.files.blob(file.blobId).bytes }],
      media,
    );
    row.blobId = file.blobId;
    return row;
  }
  if (item.grant && (item.kind === 'folder' || item.kind === 'repo'))
    return folderRow(ctx, id, item.grant, item.kind === 'folder' ? [] : undefined);
  if (item.kind !== 'link' && item.kind !== 'repo') fail('rpc.invalid_input');
  const url = parseUrl(item.location, item.kind === 'repo');
  return makeItem(
    state,
    id,
    {
      kind: item.kind,
      origin: item.kind === 'repo' ? 'git' : 'url',
      name: url.pathname.split('/').at(-1) || url.hostname,
      location: url.href,
    },
    state.knowledge.addresses.get(url.href) ?? [],
  );
}

export function stageCollections(ctx: MockContext, agent: Agent, form: CreationForm) {
  const { state } = ctx;
  const id = agent.id;
  const used = new Set<string>();
  // Validators resolve the new owner synchronously. Publish no agent or claims before all rows pass.
  state.agents.push(agent);
  try {
    const items = (form.knowledge ?? []).map((item) => ({
      row: prepareKnowledge(ctx, id, item, used),
      upload: item.uploadId,
    }));
    const skills = (form.skills ?? []).map((skill) => {
      const files = skill.files.map((file) => {
        if (!file.uploadId || used.has(file.uploadId)) fail('upload.not_found');
        used.add(file.uploadId);
        return state.files.receipt(file.uploadId);
      });
      return {
        guide: draft(state, { form: { ...skill, scope: 'agent', agentId: id }, files }),
        files,
      };
    });
    if (new Set(skills.map((s) => s.guide.skill.name)).size !== skills.length)
      fail('skill.name_taken');
    if (items.length > 200) fail('knowledge.limit_reached');
    const keys = items.map(({ row }) => row.item.origin + ':' + (row.blobId ?? row.item.location));
    if (new Set(keys).size !== keys.length) fail('knowledge.duplicate');
    return () => {
      for (const { row, upload } of items) {
        if (upload && row.blobId) state.files.claim(upload, row.item.id);
        indexItem(state, row);
      }
      for (const { guide, files } of skills) {
        storeSkill(state, guide);
        for (const file of files) state.files.cancel(file.uploadId);
      }
    };
  } finally {
    state.agents.pop();
  }
}
