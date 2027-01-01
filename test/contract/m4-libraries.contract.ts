import { describe, expect, it, onTestFinished } from 'vitest';
import { LEGS } from './transport';
import { drivenAgent, SEED_RUN } from './seed';
import { upload } from './m4-file';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`Context libraries over ${leg.name}`, () => {
    async function team() {
      const b = await leg.factory('team');
      onTestFinished(() => b.close());
      const agent = await drivenAgent(b.client);
      return { client: b.client, agentId: agent.id, name: agent.name };
    }
    it('L11 verifies revisions, rollback, scoped counts and confirmed clearing', async () => {
      const { client, agentId, name } = await team();
      const { memory } = client;
      const note = {
        agentId,
        scope: 'agent',
        kind: 'fact',
        title: 'Delivery',
        content: 'A coral bicycle arrives in May.',
      } as const;
      const {
        value: { id },
        changeSeq,
      } = await memory.create(note);
      const streamId = 'memory-grant-feed';
      const feed = await client.feed.changes({
        after: changeSeq - 1,
        streamId,
        topics: ['memory:agent:' + agentId],
      });
      try {
        expect((await feed.next()).value).toMatchObject({
          type: 'items',
          items: expect.arrayContaining([
            expect.objectContaining({
              topic: 'memory',
              entityId: 'agent:' + agentId,
              op: 'invalidate',
            }),
          ]),
        });
      } finally {
        await client.streams.cancel({ streamId });
        await feed.return(undefined);
      }
      await expect(memory.create(note)).rejects.toMatchObject({ code: 'memory.duplicate' });
      expect(
        (
          await memory.update({
            id,
            patch: { content: 'A coral bicycle arrives in June.', pinned: true },
          })
        ).value.pinned,
      ).toBe(true);
      const original = (await memory.get({ id })).revisions.find((r) => r.content === note.content);
      if (!original) throw new Error('Missing original revision');
      expect((await memory.restoreRevision({ id, rev: original.rev })).value.content).toBe(
        note.content,
      );
      await expect(memory.reviewImported({ ids: [id], action: 'accept' })).rejects.toMatchObject({
        code: 'memory.not_found',
      });
      await expect(memory.delete({ ids: [id, 'mem_' + SEED_RUN] })).rejects.toMatchObject({
        code: 'memory.not_found',
      });
      expect((await memory.list({ agentId, scope: 'agent' })).items.map((r) => r.id)).toEqual([id]);
      expect((await memory.consolidateNow({ agentId })).value).toEqual({ merged: 0, removed: 0 });
      await expect(memory.clear({ agentId, confirmName: 'Different' })).rejects.toMatchObject({
        code: 'agent.confirm_mismatch',
      });
      expect(await memory.counts({ agentId })).toMatchObject({ fact: 1, all: 1, pinned: 1 });
      const other = (await memory.create({ ...note, content: 'Another entry.' })).value;
      await memory.delete({ ids: [other.id] });
      expect((await memory.clear({ agentId, confirmName: name })).value.deleted).toBe(1);
      expect((await memory.counts({ agentId })).all).toBe(0);
    }, 30000);
    it('L13 indexes an upload, guards sync transitions and removes its references', async () => {
      const { client, agentId } = await team();
      const k = client.knowledge;
      const source = await upload(
        client,
        'orchard.txt',
        Buffer.from('Apple harvest starts in September.'),
      );
      const request = { agentId, uploads: [source] };
      await expect(
        k.addFiles({ ...request, uploads: [source, { ...source, uploadId: 'upl_' + SEED_RUN }] }),
      ).rejects.toMatchObject({ code: 'upload.not_found' });
      expect(await k.list({ agentId })).toEqual([]);
      const {
        value: { items, skipped },
      } = await k.addFiles(request);
      expect(skipped).toEqual([]);
      const id = items[0]!.id;
      const indexed = () =>
        expect
          .poll(
            async () => {
              const item = await k.get({ id });
              return item.status === 'indexed' && !item.syncing;
            },
            { timeout: 10000 },
          )
          .toBe(true);
      await indexed();
      expect((await k.docs({ id })).items).toMatchObject([{ status: 'indexed' }]);
      expect((await k.chunk({ itemId: id, chunk: 1 })).text).toContain('September');
      await expect(k.retry({ id })).rejects.toMatchObject({ code: 'knowledge.not_failed' });
      await expect(k.resume({ id, confirmEstimate: true })).rejects.toMatchObject({
        code: 'knowledge.not_paused',
      });
      await expect(
        k.updateSelection({ id, selection: [{ name: 'Calendar', externalId: 'cal' }] }),
      ).rejects.toMatchObject({ code: 'integrations.not_connected' });
      expect((await k.setUntrusted({ id, untrusted: true })).value.untrusted).toBe(true);
      expect((await k.setHostCopy({ id, enabled: true })).value.hostCopy).toBe(true);
      expect((await k.setMediaReading({ id, readImages: 'off' })).value.readImages).toBe('off');
      await indexed();
      expect((await k.setMediaReading({ id, reread: true })).value.readImages).toBe('off');
      await indexed();
      await k.syncNow({ id });
      await indexed();
      await k.remove({ ids: [id] });
      expect(await k.list({ agentId })).toEqual([]);
    }, 45000);
    it('L13 refuses unsupported sources before scheduling network work', async () => {
      const {
        client: { knowledge: k },
        agentId,
      } = await team();
      const account = { brand: 'google-drive', accountId: 'acc_' + SEED_RUN } as const;
      expect(await k.sources({})).toContainEqual(
        expect.objectContaining({ brand: account.brand, connected: false }),
      );
      await expect(k.sourceBrowse(account)).rejects.toMatchObject({
        code: 'knowledge.source_unavailable',
      });
      await expect(
        k.connect({ ...account, agentId, selection: [{ externalId: 'd', name: 'Drive' }] }),
      ).rejects.toMatchObject({ code: 'knowledge.source_unavailable' });
      await expect(k.addLink({ agentId, url: 'file:///unavailable' })).rejects.toMatchObject({
        code: 'knowledge.invalid_url',
      });
      await expect(
        k.addRepo({ agentId, source: { url: 'http://example.invalid/repo' } }),
      ).rejects.toMatchObject({ code: 'knowledge.repo_scheme' });
      expect(await k.list({ agentId })).toEqual([]);
    }, 30000);
    const guide = () => ({
      scope: 'global' as const,
      name: 'team-notes',
      title: 'Team notes',
      description: 'Write a short plan.',
      instructions: 'Draft the plan.',
      files: [],
      tools: [],
    });
    it('L12 §4: a stale editor cannot widen a skill after a move and reconnect', async () => {
      const b = await leg.factory('team');
      onTestFinished(() => b.close());
      const agent = await drivenAgent(b.client);
      const {
        value: { id, version },
      } = await b.client.skills.create({ form: guide() });
      await b.client.skills.move({ id, placement: { scope: 'agent', agentId: agent.id } });
      const { skills } = await b.reconnect!();
      await expect(
        skills.update({
          id,
          baseVersion: version,
          form: { ...guide(), instructions: 'Outdated edit.' },
        }),
      ).rejects.toMatchObject({ code: 'db.conflict' });
      expect(await skills.get({ id })).toMatchObject({
        scope: 'agent',
        agentId: agent.id,
        version: version + 1,
        instructions: guide().instructions,
      });
    }, 30000);
    it('L12 AC 12: an opt-out follows a rename and ends when leaving the library', async () => {
      const { client, agentId } = await team();
      const { skills } = client;
      const {
        value: { id, version },
      } = await skills.create({ form: guide() });
      const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agentId] });
      const enabled = async () => {
        const commands = await client.chat.slashCommands({ conversationId: dm.id });
        const effective = await skills.effective({ agentId });
        return [commands.some((c) => c.id === id), effective.some((e) => e.skill.id === id)];
      };
      await skills.setEnabled({ agentId, skillId: id, enabled: false });
      const name = 'shared-notes';
      await skills.update({ id, baseVersion: version, form: { ...guide(), name } });
      expect(await enabled()).toEqual([false, false]);
      expect((await client.agents.get({ id: agentId })).disabledSkills).toContain(name);
      await skills.move({ id, placement: { scope: 'agent', agentId } });
      await skills.move({ id, placement: { scope: 'global' } });
      expect(await enabled()).toEqual([true, true]);
      expect((await client.agents.get({ id: agentId })).disabledSkills).not.toContain(name);
    }, 30000);
    it('L12 rejects stale edits and restores a version with its original attachment', async () => {
      const { client, agentId } = await team();
      const s = client.skills;
      const text = 'Do the review carefully.';
      const ref = await upload(client, 'guide.txt', Buffer.from(text));
      const form = {
        scope: 'global',
        name: 'review-guide',
        title: 'Review guide',
        description: 'Review the latest submission.',
        instructions: 'Check the attached guide.',
        files: [{ name: ref.name, sizeBytes: ref.sizeBytes }],
        tools: [],
      } as const;
      const {
        value: { id, version },
      } = await s.create({ form: { ...form, files: [...form.files], tools: [] }, files: [ref] });
      expect((await s.list({ scope: 'global' })).items.map((x) => x.id)).toContain(id);
      const approvalId = 'apr_01JM0CK0000000000000000099';
      await expect(s.get({ id, approvalId })).rejects.toMatchObject({ code: 'skill.not_found' });
      await expect(s.file({ id, path: ref.name, approvalId })).rejects.toMatchObject({
        code: 'skill.not_found',
      });
      const edit = {
        id,
        baseVersion: version,
        form: { ...form, title: 'Second revision', files: [], tools: [] },
      };
      await s.update(edit);
      await expect(s.update(edit)).rejects.toMatchObject({ code: 'db.conflict' });
      expect((await s.get({ id })).title).toBe(edit.form.title);
      const restored = (await s.restoreVersion({ id, version })).value;
      expect(restored.title).toBe(form.title);
      expect(await s.file({ id, path: ref.name })).toEqual({ text });
      expect((await s.trustScripts({ id, version: restored.version })).value.scriptsTrusted).toBe(
        true,
      );
      await expect(
        s.resolveExternalEdit({ skillId: id, root: 'absent', accept: false }),
      ).rejects.toMatchObject({ code: 'skill.not_found' });
      await s.setEnabled({ agentId, skillId: id, enabled: true });
      expect((await s.effective({ agentId })).map((x) => x.skill.id)).toContain(id);
      expect((await s.usage({ id })).agentIds).toContain(agentId);
      const placement = { scope: 'agent', agentId } as const;
      const copy = (await s.copy({ id, placement, suffix: 'local', title: 'Local review' })).value;
      expect(copy.agentId).toBe(agentId);
      expect((await s.move({ id: copy.id, placement: { scope: 'global' } })).value.scope).toBe(
        'global',
      );
      const duplicate = (await s.duplicate({ id })).value.id;
      await s.delete({ id: duplicate });
      expect((await s.list({})).items.map((x) => x.id)).not.toContain(duplicate);
      await s.restore({ id: duplicate });
      expect((await s.get({ id: duplicate })).id).toBe(duplicate);
    }, 30000);
  });
}
