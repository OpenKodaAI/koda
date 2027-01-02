import { installHandlers } from '../runtimes/install';
import { credentialHandlers } from '../runtimes/credentials';
import { acpHandlers } from '../runtimes/acp';
import { policyHandlers } from '../runtimes/policy';
import { codeMeta } from '@koda/contracts/code-meta';
import { queryKey } from '../../data/keys';
import type { MockHandler, MockHandlers } from '../handlers/types';
import { optionalKey } from '../kernel';
import { projectHandlers } from './projects';
import { treeHandlers } from './worktrees';
import { profileHandlers } from './profiles';
import { terminalHandlers } from './terminals';
import { panelHandlers } from './panel';
import { noteHandlers } from './notes';
import { refusePlain } from './plain';
import type { Handlers } from './shared';

import { listHandlers } from '../forge/lists';
import { pullHandlers } from '../forge/pulls';
import { pipelineHandlers } from '../forge/pipelines';
import { reviewHandlers } from '../forge/reviews';
import { streamHandlers } from '../forge/streams';
const handlers = {
  ...projectHandlers,
  ...treeHandlers,
  ...profileHandlers,
  ...terminalHandlers,
  ...panelHandlers,
  ...noteHandlers,
  ...streamHandlers,
  ...reviewHandlers,
  ...pipelineHandlers,
  ...pullHandlers,
  ...listHandlers,
  ...installHandlers,
  ...credentialHandlers,
  ...acpHandlers,
  ...policyHandlers,
} satisfies Required<Handlers>;

type Served = keyof typeof handlers;
const paths = Object.keys(handlers) as Served[];
export const codeVersions = Object.fromEntries(
  paths.map((path) => [path, path === 'code.startGit' ? '0.12' : '0.7']),
) as Record<Served, '0.7' | '0.12'>;
export const codeHandlers: MockHandlers = Object.fromEntries(
  paths.map((path) => {
    const handle = handlers[path] as MockHandler;
    if (path === 'providers.subscriptionOptions') return [path, handle];
    const meta = codeMeta[path];
    const run: MockHandler = (input, ctx) => {
      refusePlain(path, input, ctx);
      const key = optionalKey(input);
      if (!key || meta.kind !== 'command' || meta.sensitive) return handle(input, ctx);
      return ctx.kernel.writeOnce(ctx.clientId + '\0' + key, queryKey(path, input), () =>
        handle(input, ctx),
      );
    };
    return [path, run];
  }),
);
