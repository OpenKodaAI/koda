import type { Artifact } from '@koda/contracts/entities/artifacts';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { SkillDetail } from '@koda/contracts/entities/skills';
import type { ArtifactCreate } from '../../artifacts';
import type { Db } from '../../db';
import type { TaintStore } from '../../guardrails';
import type { createKnowledge } from '../../knowledge';
import type { MemoryModule } from '../../memory';
import type { SkillsModule } from '../../skills';
import type { Attachments } from '../../uploads';
import type { ToolSessionLog } from '../ports';
import type { Registry } from '../registry/registry';

export interface ContextToolDeps {
  memory: Pick<MemoryModule, 'inputs' | 'tools' | 'remember' | 'forget' | 'search'>;
  skills: Pick<SkillsModule, 'inputs' | 'write' | 'search' | 'readText'> & {
    loadInvoked(
      ...args: Parameters<SkillsModule['loadInvoked']>
    ): Pick<SkillDetail, 'instructions' | 'tools' | 'files'>;
  };
  knowledge: Pick<ReturnType<typeof createKnowledge>, 'available' | 'search'>;
  attachments: Pick<Attachments, 'read'>;
  artifacts: {
    create(input: ArtifactCreate): Promise<Pick<Artifact, 'id' | 'currentVersion'>>;
  };
  outputDir(agentId: string): string | null | undefined;
  taint: Pick<TaintStore, 'state' | 'raise'>;
  messageOf(runId: string): string | null;
  appendBlock(messageId: string, block: MessageBlockEntity): number;
}

export interface ContextTools extends ContextToolDeps {
  db: Db;
  registry: Registry;
  log: Pick<ToolSessionLog, 'append'>;
}
