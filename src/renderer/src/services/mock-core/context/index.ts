import { contextDataMeta } from '@koda/contracts/context-data-meta';
import { rendererMeta } from '../../procedures';
import { queryKey } from '../../data/keys';
import { optionalKey } from '../kernel';
import type { MockHandler, MockHandlers } from '../handlers/types';
import { memoryHandlers } from './memory';
import { embeddingHandlers } from './embeddings';
import { knowledgeHandlers } from './knowledge';
import { skillHandlers } from './skills';
import { skillImportHandlers } from './skill-import';
import { contextUsageHandlers } from './usage';
import { speechHandlers } from './speech';
import { voiceHandlers } from './voice';
import { artifactHandlers } from './artifacts';
import { agentTransferHandlers } from './agent-transfer';
import { uploadHandlers } from './uploads';
import type { ContextHandlers } from './types';

const handlers = {
  ...memoryHandlers,
  ...embeddingHandlers,
  ...knowledgeHandlers,
  ...skillHandlers,
  ...skillImportHandlers,
  ...contextUsageHandlers,
  ...voiceHandlers,
  ...speechHandlers,
  ...artifactHandlers,
  ...agentTransferHandlers,
  ...uploadHandlers,
} satisfies Required<ContextHandlers>;
type Served = keyof typeof handlers;
const paths = Object.keys(handlers) as Served[];

export const contextVersions = Object.fromEntries(
  paths.map((p) => [p, contextDataMeta[p].since]),
) as Record<Served, '0.5'>;
export const contextHandlers: MockHandlers = Object.fromEntries(
  paths.map((path) => {
    const handle = handlers[path] as MockHandler;
    const { sensitive, kind } = rendererMeta(path);
    const run: MockHandler = (input, ctx) => {
      const key = optionalKey(input);
      if (!key || sensitive || kind !== 'command') return handle(input, ctx);
      return ctx.kernel.writeOnce(
        path.includes('.import') ? ctx.clientId + '\0' + key : key,
        queryKey(path, input),
        () => handle(input, ctx),
      );
    };
    return [path, run];
  }),
);
