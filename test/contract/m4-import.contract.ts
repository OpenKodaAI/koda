import { describe, it, expect, onTestFinished } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS } from './transport';
import { drivenAgent, SEED_RUN } from './seed';
import { completed } from './m1-storage';

const missingGrant = 'AbCdEfGhIjKlMnOpQrSt_-';
const expired = 'imp_' + SEED_RUN;
const agentPick = (importId: string) => ({
  importId,
  name: 'Workshop guest',
  acceptSkills: [],
  trustScripts: [],
  acceptMemory: 'none' as const,
  pinMemory: [],
});
const skillPick = {
  name: 'review-plan',
  placement: { scope: 'global' as const },
  rename: 'review-plan-new',
  trustScripts: false,
};
async function pick(c: KodaClient, kind: 'file' | 'directory' = 'file') {
  const {
    value: { grants },
  } = await c.app.pickGrants({ kind });
  expect(grants).toHaveLength(1);
  return grants[0]!;
}
for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`Local grants and reviews over ${leg.name}`, () => {
    async function team() {
      const b = await leg.factory('team');
      onTestFinished(() => b.close());
      const agent = await drivenAgent(b.client);
      return { ...b, id: agent.id };
    }
    it('L03 rejects expired grants and review IDs without changing the team', async () => {
      const { client: c, id, reconnect } = await team();
      const before = (await c.agents.list({})).items.map((a) => a.id);
      if (leg.name === 'real')
        await expect(c.app.pickGrants({ kind: 'file' })).rejects.toMatchObject({
          code: 'core.no_host',
        });
      await expect(c.uploads.fromPaths({ grants: [missingGrant] })).rejects.toMatchObject({
        code: 'upload.grant_invalid',
      });
      await expect(
        c.knowledge.addFolder({ agentId: id, grant: missingGrant }),
      ).rejects.toMatchObject({ code: 'path.grant_invalid' });
      await expect(c.agents.importStage({ grant: missingGrant })).rejects.toMatchObject({
        code: 'path.grant_invalid',
      });
      await expect(c.skills.importStage({ grant: missingGrant })).rejects.toMatchObject({
        code: 'path.grant_invalid',
      });
      const other = await reconnect!();
      await expect(other.agents.importDiscard({ importId: expired })).rejects.toMatchObject({
        code: 'import.expired',
      });
      await expect(other.agents.importCommit(agentPick(expired))).rejects.toMatchObject({
        code: 'import.expired',
      });
      await expect(
        other.skills.importCommit({ importId: expired, picks: [skillPick] }),
      ).rejects.toMatchObject({ code: 'import.expired' });
      expect((await other.agents.importReviews({})).items).toEqual([]);
      expect((await other.agents.list({})).items.map((a) => a.id)).toEqual(before);
    }, 30000);
    it('L10 keeps staging local to its owner and consumes the package exactly once', async () => {
      const { client: c, id, files, reconnect } = await team();
      const status = await c.agents.storage({ id, recount: true });
      expect(status.usedBytes).toBeGreaterThanOrEqual(0);
      const include = { memory: true, knowledgeFiles: false };
      if (!files) {
        expect(leg.name).toBe('real');
        await expect(c.agents.export({ id, include })).rejects.toMatchObject({
          code: 'export.cancelled',
        });
        return;
      }
      const other = await reconnect!();
      const note = {
        kind: 'fact',
        scope: 'agent',
        agentId: id,
        title: 'Hue',
        content: 'The delivery box is teal.',
      } as const;
      await c.memory.create(note);
      await c.agents.export({ id, include });
      const grant = await pick(c);
      await expect(other.agents.importStage({ grant })).rejects.toMatchObject({
        code: 'path.grant_invalid',
      });
      const review = (await c.agents.importStage({ grant })).value;
      expect(review.memory).toMatchObject([{ content: note.content }]);
      expect((await other.agents.importReviews({})).items).toEqual([]);
      const commit = agentPick(review.importId);
      await expect(other.agents.importCommit(commit)).rejects.toMatchObject({
        code: 'import.expired',
      });
      const saved = (await c.agents.importCommit(commit)).value;
      expect(saved.name).toBe(commit.name);
      expect(saved.id).not.toBe(id);
      await expect(c.agents.importCommit(commit)).rejects.toMatchObject({ code: 'import.expired' });
    }, 30000);
    it('L12 checks the skill archive owner before accepting a renamed copy', async () => {
      const { client: c, files, reconnect } = await team();
      const form = {
        name: skillPick.name,
        scope: 'global' as const,
        title: 'Review plan',
        description: 'Review proposals and plans.',
        instructions: 'Compare options.',
        tools: [],
        files: [],
      };
      const {
        value: { id },
      } = await c.skills.create({ form });
      const send = c.skills.export({ ids: [id] });
      if (!files) {
        expect(leg.name).toBe('real');
        await expect(send).rejects.toMatchObject({ code: 'core.no_host' });
        return;
      }
      await send;
      const grant = await pick(c);
      const {
        value: { importId, skills },
      } = await c.skills.importStage({ grant });
      expect(skills[0]?.name).toBe(form.name);
      const other = await reconnect!();
      const command = { importId, picks: [skillPick] };
      await expect(other.skills.importCommit(command)).rejects.toMatchObject({
        code: 'import.expired',
      });
      expect((await c.skills.importCommit(command)).value).toMatchObject([
        { name: skillPick.rename, scriptsTrusted: false },
      ]);
    }, 30000);
    if (leg.name === 'mock') {
      it('L02 binds the inspected archive and staged selection to the picker client', async () => {
        const { client: c, files, id, reconnect } = await team();
        files!.offer({ name: 'archive.koda', bytes: new Uint8Array() });
        const destination = await pick(c);
        await completed(
          c,
          (await c.storage.export({ destination, includeWorkspaceFiles: false })).value.jobId,
        );
        const {
          value: { archiveId, agents },
        } = await c.storage.inspectImport({ archive: await pick(c) });
        expect(agents.map((a) => a.id)).toContain(id);
        const command = { archiveId, agentIds: [id] };
        const other = await reconnect!();
        await expect(other.storage.importAgents(command)).rejects.toMatchObject({
          code: 'path.grant_invalid',
        });
        const {
          value: { jobId },
        } = await c.storage.importAgents(command);
        await completed(c, jobId);
        const reviews = (await c.agents.importReviews({ jobId })).items;
        expect(reviews).toHaveLength(1);
        const importId = reviews[0]!.importId;
        await expect(other.agents.importDiscard({ importId })).rejects.toMatchObject({
          code: 'import.expired',
        });
        await c.agents.importDiscard({ importId });
        expect((await c.agents.importReviews({ jobId })).items).toEqual([]);
      }, 30000);
      it('L14 imports a selected file once and L13 indexes a selected folder', async () => {
        const { client: c, files, id } = await team();
        const input = { name: 'report.txt', bytes: Buffer.from('A report for review.') };
        files!.offer(input);
        const grants = [await pick(c)];
        expect((await c.uploads.fromPaths({ grants })).value).toMatchObject([
          { name: input.name, sizeBytes: input.bytes.length },
        ]);
        await expect(c.uploads.fromPaths({ grants })).rejects.toMatchObject({
          code: 'upload.grant_invalid',
        });
        files!.offer({ name: 'Reports', files: [input] });
        const folder = (
          await c.knowledge.addFolder({ agentId: id, grant: await pick(c, 'directory') })
        ).value;
        expect(folder.origin).toBe('local-folder');
        expect((await c.knowledge.docs({ id: folder.id })).items).toHaveLength(1);
      }, 30000);
    }
  });
}
