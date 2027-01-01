import { directoryKey } from './cli-ownership';
import { child, exact } from './disk';
import { createArchives } from './archives';
import { purgeStaging } from './attachments';
import { seedBuiltins } from './builtins';
import { createLibrary } from './library';
import { createMaterializer } from './materialize';
import type { SkillsDeps, SkillsModule } from './ports';
import { skillInputs } from './write-request';
import { createWrites } from './writes';

export type * from './ports';
export { skillInputs };
export { clearSkillReviews } from './reviews';
export { skillsImportSanitizer } from './import-sanitizer';

export function createSkills(deps: SkillsDeps): SkillsModule {
  const lib = createLibrary(deps);
  const archives = createArchives(lib.ctx);
  const cli = createMaterializer(lib);
  const writes = createWrites(lib.ctx);

  async function maintain() {
    await cli.settle();
    archives.expire();
    lib.purge();
  }

  return {
    agents: lib.agents,
    service: { ...lib.service, ...archives.service, resolveExternalEdit: cli.resolveExternalEdit },
    commands: lib.commands,
    index: lib.index,
    carried: lib.carried,
    discover: lib.discover,
    search: lib.search,
    load: lib.load,
    loadInvoked: lib.loadInvoked,
    readFile: lib.readFile,
    readText: lib.readText,
    ...writes,
    inputs: skillInputs,
    canMaterialize: cli.canMaterialize,
    materialize: cli.materialize,
    recoverCheckouts: cli.recover,
    settle: cli.settle,
    exportFiles: archives.exportFiles,
    async prepareImport(folder, files) {
      const { review, commit, release } = await archives.prepareImport(folder, files);
      return { review, commit, release };
    },
    async boot() {
      purgeStaging(lib.ctx);
      await cli.recover();
      await maintain();
      await seedBuiltins(lib.ctx);
    },
    refresh: lib.refresh,
    maintain,
    close: cli.close,
  };
}

export { renderSkill } from './format';
export { sanitize as sanitizeImportFile } from './review';
export const skillDirectories = { child, exact, key: directoryKey };
