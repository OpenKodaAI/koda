import type { ContextServices } from '../context-services';
import { type Implementer, notImplemented } from './shared';

export function contextLibraries(os: Implementer, services: ContextServices = {}) {
  const memory = services.memory;
  const skills = services.skills;
  const knowledge = services.knowledge;
  return {
    memory: {
      list: os.memory.list.handler(
        memory
          ? ({ input, context: caller }) => memory.list(input, caller)
          : notImplemented('memory.list'),
      ),
      get: os.memory.get.handler(
        memory
          ? ({ input, context: caller }) => memory.get(input, caller)
          : notImplemented('memory.get'),
      ),
      counts: os.memory.counts.handler(
        memory
          ? ({ input, context: caller }) => memory.counts(input, caller)
          : notImplemented('memory.counts'),
      ),
      embeddingStatus: os.memory.embeddingStatus.handler(
        memory
          ? ({ input, context: caller }) => memory.embeddingStatus(input, caller)
          : notImplemented('memory.embeddingStatus'),
      ),
      create: os.memory.create.handler(
        memory
          ? ({ input, context: caller }) => memory.create(input, caller)
          : notImplemented('memory.create'),
      ),
      update: os.memory.update.handler(
        memory
          ? ({ input, context: caller }) => memory.update(input, caller)
          : notImplemented('memory.update'),
      ),
      delete: os.memory.delete.handler(
        memory
          ? ({ input, context: caller }) => memory.delete(input, caller)
          : notImplemented('memory.delete'),
      ),
      clear: os.memory.clear.handler(
        memory
          ? ({ input, context: caller }) => memory.clear(input, caller)
          : notImplemented('memory.clear'),
      ),
      restoreRevision: os.memory.restoreRevision.handler(
        memory
          ? ({ input, context: caller }) => memory.restoreRevision(input, caller)
          : notImplemented('memory.restoreRevision'),
      ),
      consolidateNow: os.memory.consolidateNow.handler(
        memory
          ? ({ input, context: caller }) => memory.consolidateNow(input, caller)
          : notImplemented('memory.consolidateNow'),
      ),
      setEmbeddingModel: os.memory.setEmbeddingModel.handler(
        memory
          ? ({ input, context: caller }) => memory.setEmbeddingModel(input, caller)
          : notImplemented('memory.setEmbeddingModel'),
      ),
      acceptModelDownload: os.memory.acceptModelDownload.handler(
        memory
          ? ({ input, context: caller }) => memory.acceptModelDownload(input, caller)
          : notImplemented('memory.acceptModelDownload'),
      ),
      resumeEmbedding: os.memory.resumeEmbedding.handler(
        memory
          ? ({ input, context: caller }) => memory.resumeEmbedding(input, caller)
          : notImplemented('memory.resumeEmbedding'),
      ),
      reviewImported: os.memory.reviewImported.handler(
        memory
          ? ({ input, context: caller }) => memory.reviewImported(input, caller)
          : notImplemented('memory.reviewImported'),
      ),
    },
    skills: {
      list: os.skills.list.handler(
        skills
          ? ({ input, context: caller }) => skills.list(input, caller)
          : notImplemented('skills.list'),
      ),
      get: os.skills.get.handler(
        skills
          ? ({ input, context: caller }) => skills.get(input, caller)
          : notImplemented('skills.get'),
      ),
      file: os.skills.file.handler(
        skills
          ? ({ input, context: caller }) => skills.file(input, caller)
          : notImplemented('skills.file'),
      ),
      effective: os.skills.effective.handler(
        skills
          ? ({ input, context: caller }) => skills.effective(input, caller)
          : notImplemented('skills.effective'),
      ),
      usage: os.skills.usage.handler(
        skills
          ? ({ input, context: caller }) => skills.usage(input, caller)
          : notImplemented('skills.usage'),
      ),
      create: os.skills.create.handler(
        skills
          ? ({ input, context: caller }) => skills.create(input, caller)
          : notImplemented('skills.create'),
      ),
      update: os.skills.update.handler(
        skills
          ? ({ input, context: caller }) => skills.update(input, caller)
          : notImplemented('skills.update'),
      ),
      restoreVersion: os.skills.restoreVersion.handler(
        skills
          ? ({ input, context: caller }) => skills.restoreVersion(input, caller)
          : notImplemented('skills.restoreVersion'),
      ),
      move: os.skills.move.handler(
        skills
          ? ({ input, context: caller }) => skills.move(input, caller)
          : notImplemented('skills.move'),
      ),
      copy: os.skills.copy.handler(
        skills
          ? ({ input, context: caller }) => skills.copy(input, caller)
          : notImplemented('skills.copy'),
      ),
      duplicate: os.skills.duplicate.handler(
        skills
          ? ({ input, context: caller }) => skills.duplicate(input, caller)
          : notImplemented('skills.duplicate'),
      ),
      delete: os.skills.delete.handler(
        skills
          ? ({ input, context: caller }) => skills.delete(input, caller)
          : notImplemented('skills.delete'),
      ),
      restore: os.skills.restore.handler(
        skills
          ? ({ input, context: caller }) => skills.restore(input, caller)
          : notImplemented('skills.restore'),
      ),
      setEnabled: os.skills.setEnabled.handler(
        skills
          ? ({ input, context: caller }) => skills.setEnabled(input, caller)
          : notImplemented('skills.setEnabled'),
      ),
      trustScripts: os.skills.trustScripts.handler(
        skills
          ? ({ input, context: caller }) => skills.trustScripts(input, caller)
          : notImplemented('skills.trustScripts'),
      ),
      export: os.skills.export.handler(
        skills
          ? ({ input, context: caller }) => skills.export(input, caller)
          : notImplemented('skills.export'),
      ),
      importStage: os.skills.importStage.handler(
        skills
          ? ({ input, context: caller }) => skills.importStage(input, caller)
          : notImplemented('skills.importStage'),
      ),
      importCommit: os.skills.importCommit.handler(
        skills
          ? ({ input, context: caller }) => skills.importCommit(input, caller)
          : notImplemented('skills.importCommit'),
      ),
      resolveExternalEdit: os.skills.resolveExternalEdit.handler(
        skills
          ? ({ input, context: caller }) => skills.resolveExternalEdit(input, caller)
          : notImplemented('skills.resolveExternalEdit'),
      ),
    },
    knowledge: {
      list: os.knowledge.list.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.list(input, caller)
          : notImplemented('knowledge.list'),
      ),
      get: os.knowledge.get.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.get(input, caller)
          : notImplemented('knowledge.get'),
      ),
      docs: os.knowledge.docs.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.docs(input, caller)
          : notImplemented('knowledge.docs'),
      ),
      sourceBrowse: os.knowledge.sourceBrowse.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.sourceBrowse(input, caller)
          : notImplemented('knowledge.sourceBrowse'),
      ),
      sources: os.knowledge.sources.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.sources(input, caller)
          : notImplemented('knowledge.sources'),
      ),
      chunk: os.knowledge.chunk.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.chunk(input, caller)
          : notImplemented('knowledge.chunk'),
      ),
      addFiles: os.knowledge.addFiles.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.addFiles(input, caller)
          : notImplemented('knowledge.addFiles'),
      ),
      addLink: os.knowledge.addLink.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.addLink(input, caller)
          : notImplemented('knowledge.addLink'),
      ),
      addFolder: os.knowledge.addFolder.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.addFolder(input, caller)
          : notImplemented('knowledge.addFolder'),
      ),
      addRepo: os.knowledge.addRepo.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.addRepo(input, caller)
          : notImplemented('knowledge.addRepo'),
      ),
      connect: os.knowledge.connect.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.connect(input, caller)
          : notImplemented('knowledge.connect'),
      ),
      updateSelection: os.knowledge.updateSelection.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.updateSelection(input, caller)
          : notImplemented('knowledge.updateSelection'),
      ),
      retry: os.knowledge.retry.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.retry(input, caller)
          : notImplemented('knowledge.retry'),
      ),
      syncNow: os.knowledge.syncNow.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.syncNow(input, caller)
          : notImplemented('knowledge.syncNow'),
      ),
      remove: os.knowledge.remove.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.remove(input, caller)
          : notImplemented('knowledge.remove'),
      ),
      setUntrusted: os.knowledge.setUntrusted.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.setUntrusted(input, caller)
          : notImplemented('knowledge.setUntrusted'),
      ),
      resume: os.knowledge.resume.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.resume(input, caller)
          : notImplemented('knowledge.resume'),
      ),
      setMediaReading: os.knowledge.setMediaReading.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.setMediaReading(input, caller)
          : notImplemented('knowledge.setMediaReading'),
      ),
      acceptOcrDownload: os.knowledge.acceptOcrDownload.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.acceptOcrDownload(input, caller)
          : notImplemented('knowledge.acceptOcrDownload'),
      ),
      setHostCopy: os.knowledge.setHostCopy.handler(
        knowledge
          ? ({ input, context: caller }) => knowledge.setHostCopy(input, caller)
          : notImplemented('knowledge.setHostCopy'),
      ),
    },
  };
}
