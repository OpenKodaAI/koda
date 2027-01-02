import { connectionMeta } from '@koda/contracts/connection-meta';
import { queryKey } from '../../data/keys';
import type { MockHandler, MockHandlers } from '../handlers/types';
import { optionalKey } from '../kernel';
import { accountHandlers } from './accounts';
import { connectHandlers } from './connect';
import { serverHandlers } from './servers';
import { serviceCardHandlers } from './service-card';
import { authHandlers } from './auth';
import { toolHandlers } from './tools';
import { discoveryHandlers } from './discovery';
import type { Handlers } from './shared';

const handlers = {
  ...accountHandlers,
  ...connectHandlers,
  ...serverHandlers,
  ...authHandlers,
  ...toolHandlers,
  ...discoveryHandlers,
  ...serviceCardHandlers,
} satisfies Required<Handlers>;
type Served = keyof typeof handlers;
const paths = Object.keys(handlers) as Served[];
export const connectionVersions = Object.fromEntries(
  paths.map((p) => [p, connectionMeta[p].since]),
) as Record<Served, '0.6'>;
export const connectionHandlers: MockHandlers = Object.fromEntries(
  paths.map((path) => {
    const handle = handlers[path] as MockHandler;
    const { kind, sensitive } = connectionMeta[path];
    const run: MockHandler = (input, ctx) => {
      const key = optionalKey(input);
      if (!key || sensitive || kind !== 'command') return handle(input, ctx);
      return ctx.kernel.writeOnce(ctx.clientId + '\0' + key, queryKey(path, input), () =>
        handle(input, ctx),
      );
    };
    return [path, run];
  }),
);
