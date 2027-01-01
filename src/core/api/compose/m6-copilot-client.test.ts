import { it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { twoTurns } from './m6-codex-client-fixture';

const server = () => startFakeProviderServer([...defaultRoutes]);

it.skipIf(process.platform === 'win32')(
  'L05 AC 2, L05 AC 13, L05 AC 19: Copilot SDK carries two measured UTF-8 turns and rejects a disabled third turn',
  () => twoTurns('copilot', server),
);
